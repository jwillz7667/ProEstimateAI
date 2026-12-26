import {
  ApiError,
  type GenerateContentConfig,
  GoogleGenAI,
  HarmBlockThreshold,
  HarmCategory,
  createPartFromBase64,
  createPartFromText,
  createUserContent,
  ThinkingLevel,
} from "@google/genai";
import { env } from "../config/env";
import { logger } from "../config/logger";
import { aspectRatioForProjectType } from "./image-framing";
import { generatePreviewImagePiAPI, PiAPITaskUnresolved } from "./piapi-image-gen";
import { generatePreviewImageFal, ImageSafetyError } from "./fal-image-gen";
import { getImagePrompt, getProviderImagePrompt } from "./prompts";
import {
  PromptContext,
  QualityTier,
  RecurrenceFrequency,
} from "./prompts/types";

const GOOGLE_THINKING_LEVELS: Record<typeof env.GOOGLE_IMAGE_THINKING_LEVEL, ThinkingLevel | undefined> = {
  minimal: ThinkingLevel.MINIMAL,
  low: ThinkingLevel.LOW,
  medium: ThinkingLevel.MEDIUM,
  high: ThinkingLevel.HIGH,
  default: undefined,
};

/** Upper bound for one Google image request (renders typically take 10-40s). */
const GOOGLE_IMAGE_TIMEOUT_MS = 90_000;

const NANO_BANANA_2_1_MODEL = "gemini-nano-banana-2.1";

let genAI: GoogleGenAI | null = null;

function getClient(): GoogleGenAI {
  if (!genAI) {
    if (!env.GOOGLE_AI_API_KEY) {
      throw new Error("GOOGLE_AI_API_KEY is not configured");
    }
    genAI = new GoogleGenAI({ apiKey: env.GOOGLE_AI_API_KEY });
  }
  return genAI;
}

export interface GeneratedImage {
  base64Data: string;
  mimeType: string;
  durationMs: number;
}

export interface MaterialSpec {
  name: string;
  category?: string;
  quantity?: number;
  unit?: string;
}

/**
 * Everything the orchestrator hands to the image-gen pipeline. The optional
 * measurement fields (`lawnAreaSqFt`, `roofAreaSqFt`, `zip`) are populated by
 * the maps integration; the recurrence fields drive LAWN_CARE bids; both are
 * forwarded into the prompt library so the per-type module can ground its
 * scene description in real numbers.
 */
export interface ImageGenContext {
  projectType: string;
  qualityTier: string;
  squareFootage?: string;
  dimensions?: string;
  projectTitle: string;
  projectDescription?: string;
  materials?: MaterialSpec[];

  // Property measurements (optional — populated by maps integration).
  lawnAreaSqFt?: number | null;
  roofAreaSqFt?: number | null;
  zip?: string | null;

  // Recurrence (LAWN_CARE only).
  isRecurring?: boolean;
  recurrenceFrequency?: RecurrenceFrequency | null;
  visitsPerMonth?: number | null;
  contractMonths?: number | null;
}

/**
 * Map the orchestrator-facing `ImageGenContext` (string-typed for legacy
 * reasons) into the strictly-typed `PromptContext` the prompt library
 * consumes. Centralizing the coercion here means new fields only need to
 * be added once.
 */
export function toPromptContext(ctx: ImageGenContext): PromptContext {
  const tier = (ctx.qualityTier?.toUpperCase() ?? "STANDARD") as QualityTier;
  const sf = ctx.squareFootage ? Number(ctx.squareFootage) : null;
  return {
    projectType: ctx.projectType.toUpperCase(),
    qualityTier: tier === "LUXURY" || tier === "PREMIUM" ? tier : "STANDARD",
    squareFootage: Number.isFinite(sf) ? sf : null,
    dimensions: ctx.dimensions ?? null,
    projectTitle: ctx.projectTitle,
    projectDescription: ctx.projectDescription ?? null,
    materials: ctx.materials,
    lawnAreaSqFt: ctx.lawnAreaSqFt ?? null,
    roofAreaSqFt: ctx.roofAreaSqFt ?? null,
    zip: ctx.zip ?? null,
    isRecurring: ctx.isRecurring,
    recurrenceFrequency: ctx.recurrenceFrequency ?? null,
    visitsPerMonth: ctx.visitsPerMonth ?? null,
    contractMonths: ctx.contractMonths ?? null,
  };
}

/**
 * The full prompt sent to the image model. For the reference-photo path
 * (PiAPI / Google with attached photo) we use the camera-locked
 * `getImageEditPrompt` and explicitly do NOT splice in the per-type
 * `getImagePrompt`, because per-type modules carry their own framing
 * language ("16:9 from the curb at golden hour") that used to override
 * the soft "keep angle" hint and produce reframed afters that no longer
 * matched the source. For text-to-image we lead with the full per-type
 * system prompt.
 */
function buildFullPrompt(
  userPrompt: string,
  context: ImageGenContext,
  hasReferencePhoto: boolean,
): string {
  return getProviderImagePrompt(userPrompt, toPromptContext(context), hasReferencePhoto);
}

export interface ReferencePhoto {
  base64Data: string;
  mimeType: string;
}

/**
 * Generate a preview image using the best available provider.
 *
 * Providers are tried in env.IMAGE_PROVIDER_ORDER (default "google,piapi"),
 * skipping any without a key:
 *   - google: Nano Banana 2.1 via the Gemini API (GOOGLE_AI_API_KEY).
 *   - piapi: Nano Banana 2.1 via PiAPI, with Nano Banana 2 as its own last
 *     resort (PIAPI_API_KEY).
 *   - fal: FLUX.2 Flash (FAL_KEY). A fal safety rejection stops the chain.
 *
 * All return GeneratedImage with the same shape; the caller is unaware
 * of which provider fulfilled the request.
 */
export async function generatePreviewImage(
  userPrompt: string,
  context: ImageGenContext,
  referencePhoto?: ReferencePhoto,
  referenceAssetUrl?: string,
): Promise<GeneratedImage | null> {
  // Google receives image bytes, not the asset URL. Never reinterpret an edit
  // as a text-only request if the caller could not load its source photograph.
  if (referenceAssetUrl && !referencePhoto) {
    logger.warn("Reference asset provided without image bytes — refusing text-only generation");
    return null;
  }

  for (const provider of new Set(env.IMAGE_PROVIDER_ORDER)) {
    if (provider === "fal") {
      if (!env.FAL_KEY) continue;
      try {
        const result = await generatePreviewImageFal({
          prompt: buildFullPrompt(userPrompt, context, !!referencePhoto),
          projectType: context.projectType,
          referencePhoto,
        });
        if (result) return result;
      } catch (error) {
        if (error instanceof ImageSafetyError) {
          logger.warn({ provider: "fal" }, "Image safety rejection; generation stopped");
          return null;
        }
        logger.warn({ provider: "fal" }, "FLUX.2 Flash unavailable; trying next provider");
      }
      continue;
    }

    if (provider === "google") {
      if (!env.GOOGLE_AI_API_KEY) continue;
      try {
        logger.info({ provider: "google" }, "Attempting Google GenAI image generation");
        const googleResult = await generatePreviewImageGoogle(userPrompt, context, referencePhoto);
        if (googleResult) {
          logger.info(
            { provider: "google", durationMs: googleResult.durationMs },
            "Google GenAI generation succeeded",
          );
          return googleResult;
        }
        logger.warn({ provider: "google" }, "Google GenAI returned null; trying next provider");
      } catch (googleErr) {
        if (googleErr instanceof ImageSafetyError) {
          logger.warn({ provider: "google" }, "Image safety rejection; generation stopped");
          return null;
        }
        logger.error({ provider: "google" }, "Google GenAI generation failed; trying next provider");
      }
      continue;
    }

    if (!env.PIAPI_API_KEY) continue;
    try {
      logger.info({ provider: "piapi" }, "Attempting PiAPI image generation");
      const piResult = await generatePreviewImagePiAPI({
        userPrompt,
        context,
        referencePhoto,
        referenceAssetUrl,
      });
      if (piResult) {
        logger.info(
          { provider: "piapi", durationMs: piResult.durationMs },
          "PiAPI generation succeeded",
        );
        return piResult;
      }
      logger.warn({ provider: "piapi" }, "PiAPI returned null; trying next provider");
    } catch (piErr) {
      if (piErr instanceof PiAPITaskUnresolved) {
        logger.warn({ provider: "piapi" }, "Possibly billed task has no usable result, stopping provider fallback");
        return null;
      }
      if (piErr instanceof ImageSafetyError) {
        logger.warn({ provider: "piapi" }, "Image safety rejection; generation stopped");
        return null;
      }
      logger.error({ provider: "piapi" }, "PiAPI generation failed; trying next provider");
    }
  }

  logger.error(
    { order: env.IMAGE_PROVIDER_ORDER },
    "No image generation provider produced an image (check IMAGE_PROVIDER_ORDER and provider keys)",
  );
  return null;
}

async function generatePreviewImageGoogle(
  userPrompt: string,
  context: ImageGenContext,
  referencePhoto?: ReferencePhoto,
): Promise<GeneratedImage | null> {
  try {
    const ai = getClient();
    const fullPrompt = buildFullPrompt(userPrompt, context, !!referencePhoto);
    const startMs = Date.now();

    // The API chooses the reference image's ratio when aspectRatio is omitted.
    // Category framing would otherwise conflict with a camera-locked edit.
    // https://ai.google.dev/api/generate-content#ImageConfig
    const aspectRatio = referencePhoto
      ? undefined
      : aspectRatioForProjectType(context.projectType);

    // Edit-mode wants a tight camera lock so the after lines up with the
    // before in the slider. Text-to-image wants enough creativity to
    // produce an aspirational hero shot. The two modes get different
    // (temperature, topP) accordingly.
    const temperature = referencePhoto ? 0.3 : 0.7;
    const topP = referencePhoto ? 0.85 : 0.9;

    logger.info(
      {
        model: NANO_BANANA_2_1_MODEL,
        provider: "google",
        projectType: context.projectType,
        qualityTier: context.qualityTier,
        aspectRatio,
        imageSize: "1K",
        hasReferencePhoto: !!referencePhoto,
        mode: referencePhoto ? "edit" : "text-to-image",
        temperature,
        topP,
      },
      "Starting Google GenAI image generation",
    );

    const contents = referencePhoto
      ? createUserContent([
          createPartFromBase64(
            referencePhoto.base64Data,
            referencePhoto.mimeType,
          ),
          createPartFromText(fullPrompt),
        ])
      : fullPrompt;

    const thinkingLevel = GOOGLE_THINKING_LEVELS[env.GOOGLE_IMAGE_THINKING_LEVEL];
    const config = (withThinking: boolean): GenerateContentConfig => ({
      // A hung call would otherwise block the PiAPI fallback until the
      // stuck-job reaper (10+ min) fails the generation.
      abortSignal: AbortSignal.timeout(GOOGLE_IMAGE_TIMEOUT_MS),
      ...(withThinking && thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
      temperature,
      topP,
      maxOutputTokens: 32768,
      responseModalities: referencePhoto ? ["TEXT", "IMAGE"] : ["IMAGE"],
      safetySettings: [
        {
          category: HarmCategory.HARM_CATEGORY_HARASSMENT,
          threshold: HarmBlockThreshold.OFF,
        },
        {
          category: HarmCategory.HARM_CATEGORY_HATE_SPEECH,
          threshold: HarmBlockThreshold.OFF,
        },
        {
          category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
          threshold: HarmBlockThreshold.OFF,
        },
        {
          category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
          threshold: HarmBlockThreshold.OFF,
        },
      ],
      imageConfig: {
        ...(aspectRatio ? { aspectRatio } : {}),
        imageSize: "1K",
      },
    });

    let response;
    try {
      response = await ai.models.generateContent({
        model: NANO_BANANA_2_1_MODEL,
        contents,
        config: config(true),
      });
    } catch (err) {
      // Only retry an explicit thinking-configuration rejection. Other bad
      // requests do not benefit from submitting the same content again.
      if (!(thinkingLevel && err instanceof ApiError && err.status === 400 && /thinking/i.test(err.message))) throw err;
      logger.warn(
        { provider: "google", thinkingLevel, status: err.status },
        "Google rejected the image request; retrying without a thinking level",
      );
      response = await ai.models.generateContent({
        model: NANO_BANANA_2_1_MODEL,
        contents,
        config: config(false),
      });
    }

    const durationMs = Date.now() - startMs;
    logger.info(
      {
        durationMs, model: NANO_BANANA_2_1_MODEL, provider: "google",
        inputTokens: response.usageMetadata?.promptTokenCount,
        outputTokens: response.usageMetadata?.candidatesTokenCount,
        thinkingTokens: response.usageMetadata?.thoughtsTokenCount,
      },
      "Google GenAI generation complete",
    );

    const candidate = response.candidates?.[0];
    if (response.promptFeedback?.blockReason ||
        /SAFETY|PROHIBITED|BLOCKLIST|RECITATION|SPII/.test(candidate?.finishReason ?? "")) {
      throw new ImageSafetyError();
    }
    const parts = candidate?.content?.parts;
    if (!parts) {
      logger.warn("Google GenAI returned no parts");
      return null;
    }

    for (const part of parts) {
      // Nano Banana can return intermediate thought images. Only publish the
      // final image, and allow the provider fallback when no usable image exists.
      if (part.thought) continue;
      const imageData = part.inlineData?.data;
      const mimeType = part.inlineData?.mimeType || "image/png";
      if (imageData?.trim() && mimeType.startsWith("image/")) {
        return {
          base64Data: imageData,
          mimeType,
          durationMs,
        };
      }
    }

    logger.warn("Google GenAI returned no image data in parts");
    return null;
  } catch (err) {
    if (err instanceof ImageSafetyError) throw err;
    logger.error(
      { provider: "google", status: err instanceof ApiError ? err.status : undefined },
      "Google GenAI image generation failed",
    );
    return null;
  }
}

/**
 * Returns the system prompt for a given context — stored on the generation
 * record so we can audit exactly what we asked the model.
 */
export function getSystemPrompt(context: ImageGenContext): string {
  return getImagePrompt(toPromptContext(context));
}
