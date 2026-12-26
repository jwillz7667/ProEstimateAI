import { ImageSafetyError } from "./fal-image-gen";
import { env } from "../config/env";
import { logger } from "../config/logger";
import { aspectRatioForProjectType, aspectRatioForReferencePhoto } from "./image-framing";
import type {
  GeneratedImage,
  ImageGenContext,
  ReferencePhoto,
} from "./image-gen";
import { toPromptContext } from "./image-gen";
import { getProviderImagePrompt } from "./prompts";

const PIAPI_BASE_URL = "https://api.piapi.ai/api/v1";
const POLL_INTERVAL_MS = 3000;
const MAX_POLL_ATTEMPTS = 40; // 40 * 3s = 2 minutes max
const IMAGE_DOWNLOAD_TIMEOUT_MS = 30000;

// ─── PiAPI Task Types ───────────────────────────────────────────────────────

interface PiAPITaskInput {
  prompt: string;
  image_urls?: string[];
  output_format: string;
  aspect_ratio: string;
  resolution: string;
}

interface PiAPICreateRequest {
  model: string;
  task_type: string;
  input: PiAPITaskInput;
}

interface PiAPITaskResponse {
  code: number;
  message: string;
  data: {
    task_id: string;
    status: "pending" | "processing" | "completed" | "failed" | "staged";
    output: {
      image_urls?: string[];
      image_url?: string;
    } | null;
    error?: {
      code: number;
      message: string;
      raw_message?: string;
    };
    meta?: {
      created_at: string;
      started_at: string | null;
      ended_at: string | null;
    };
  };
}

// ─── HTTP Helpers ───────────────────────────────────────────────────────────

// A provider may return HTTP 500 for depleted credits. Classify these
// locally and never log the raw body, which can echo customer inputs.
class PiAPIError extends Error {
  constructor(readonly status: number, readonly reason: "credits" | "request" | "unavailable") {
    super("PiAPI " + reason);
  }
}

function taskError(status: number, detail: string) {
  if (/content.policy|safety|nsfw|moderation/i.test(detail)) return new ImageSafetyError();
  if (/insufficient|credits?|balance|billing|quota/i.test(detail)) return new PiAPIError(status, "credits");
  return new PiAPIError(status, status === 503 || status === 404 ? "unavailable" : "request");
}

/** A second model is only safe before the first submission is accepted. */
class ModelUnavailable extends Error {}

/** The provider may have charged for this job. Stop the entire fallback chain. */
export class PiAPITaskUnresolved extends Error {}

async function piapiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const apiKey = env.PIAPI_API_KEY;
  if (!apiKey) {
    throw new Error("PIAPI_API_KEY is not configured");
  }

  const url = `${PIAPI_BASE_URL}${path}`;
  const response = await fetch(url, {
    // Per-request cap; task polling has its own overall deadline.
    signal: AbortSignal.timeout(30_000),
    ...options,
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": apiKey,
      ...options?.headers,
    },
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "no body");
    throw taskError(response.status, text);
  }

  return response.json() as Promise<T>;
}

async function downloadImageAsBase64(
  imageUrl: string,
): Promise<{ base64Data: string; mimeType: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    IMAGE_DOWNLOAD_TIMEOUT_MS,
  );

  try {
    const response = await fetch(imageUrl, { signal: controller.signal });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw taskError(response.status, "");
    }

    const contentType = response.headers.get("content-type") || "image/png";
    const arrayBuffer = await response.arrayBuffer();
    const base64Data = Buffer.from(arrayBuffer).toString("base64");

    return { base64Data, mimeType: contentType.split(";")[0].trim() };
  } finally {
    clearTimeout(timeout);
  }
}

// ─── Task Lifecycle ─────────────────────────────────────────────────────────

async function createTask(request: PiAPICreateRequest): Promise<string> {
  try {
    const result = await piapiFetch<PiAPITaskResponse>("/task", {
      method: "POST",
      body: JSON.stringify(request),
    });
    if (!Number.isInteger(result?.code)) throw new PiAPITaskUnresolved();
    if (result.code !== 200) {
      throw taskError(result.code, JSON.stringify([result.message, result.data?.error]));
    }
    if (typeof result.data?.task_id !== "string" || !result.data.task_id.trim()) {
      throw new PiAPITaskUnresolved();
    }
    return result.data.task_id;
  } catch (err) {
    if (err instanceof ImageSafetyError) throw err;
    // A timeout or a malformed response cannot rule out a successful POST.
    if (!(err instanceof PiAPIError)) throw new PiAPITaskUnresolved();
    if (err.reason === "unavailable") throw new ModelUnavailable();
    if (err.reason === "request" && err.status >= 500) throw new PiAPITaskUnresolved();
    throw err;
  }
}

/** Retry a transient read once, without resubmitting a paid job. */
async function retryRead<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    const transient = err instanceof PiAPIError
      ? err.reason !== "credits" && (err.status === 429 || err.status >= 500)
      : err instanceof TypeError || (err instanceof Error && ["TimeoutError", "AbortError"].includes(err.name));
    if (!transient) throw err;
    await new Promise(resolve => setTimeout(resolve, 500));
    return read();
  }
}

async function pollTask(taskId: string): Promise<PiAPITaskResponse["data"]> {
  for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt++) {
    const result = await retryRead(() => piapiFetch<PiAPITaskResponse>(`/task/${taskId}`));
    if (result.code !== 200) throw taskError(result.code, JSON.stringify([result.message, result.data?.error]));

    const status = result.data?.status;

    if (status === "completed") {
      return result.data;
    }

    if (status === "failed") {
      throw taskError(result.data.error?.code ?? 500, JSON.stringify([result.message, result.data.error]));
    }

    // Still pending/processing — wait before next poll
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  throw new Error(
    `PiAPI task ${taskId} timed out after ${(MAX_POLL_ATTEMPTS * POLL_INTERVAL_MS) / 1000}s`,
  );
}

// ─── Public API ─────────────────────────────────────────────────────────────

/**
 * Reference edits require both the image bytes (for source dimensions) and
 * a publicly accessible URL pointing to that same image (for PiAPI's input).
 * An incomplete reference is rejected rather than becoming text-to-image.
 */
export interface PiAPIGenerateOptions {
  userPrompt: string;
  context: ImageGenContext;
  referencePhoto?: ReferencePhoto;
  referenceAssetUrl?: string;
}

/**
 * Generate a remodel preview image using PiAPI Nano Banana 2.1.
 *
 * Flow: create task → poll until complete → download image → return base64.
 * Primary model: nano-banana-2.1.
 * Fallback within PiAPI: nano-banana-2 if 2.1 is unavailable.
 */
export async function generatePreviewImagePiAPI(
  options: PiAPIGenerateOptions,
): Promise<GeneratedImage | null> {
  const { userPrompt, context, referencePhoto, referenceAssetUrl } = options;
  const startMs = Date.now();

  // The URL supplies PiAPI's image; the same image bytes supply its framing.
  // Refuse incomplete inputs instead of silently changing an edit into a new
  // scene, or guessing category framing for a URL whose dimensions are unknown.
  if ((referencePhoto || referenceAssetUrl) && (!referencePhoto || !referenceAssetUrl?.trim())) {
    logger.warn("PiAPI reference edit requires both image bytes and an asset URL");
    return null;
  }

  let aspectRatio: string;
  try {
    aspectRatio = referencePhoto
      ? await aspectRatioForReferencePhoto(referencePhoto)
      : aspectRatioForProjectType(context.projectType);
  } catch (err) {
    logger.warn({ err }, "PiAPI reference photo is unreadable — refusing generation");
    return null;
  }

  // Build prompt — same rich prompt as the Google GenAI path
  const prompt = buildPiAPIPrompt(userPrompt, context, !!referenceAssetUrl);

  // Build image_urls from the reference photo (PiAPI needs public URLs)
  const imageUrls: string[] = [];
  if (referenceAssetUrl) {
    imageUrls.push(referenceAssetUrl);
  }

  const taskType = "nano-banana-2.1";

  logger.info(
    {
      taskType,
      projectType: context.projectType,
      qualityTier: context.qualityTier,
      aspectRatio,
      hasRefPhoto: imageUrls.length > 0,
    },
    "Starting PiAPI image generation",
  );

  for (const model of [taskType, "nano-banana-2"]) {
    try {
      const result = await attemptGeneration(model, prompt, imageUrls, aspectRatio);
      const durationMs = Date.now() - startMs;
      logger.info({ durationMs, taskType: model, provider: "piapi" }, "PiAPI generation completed");
      return { ...result, durationMs };
    } catch (error) {
      if (error instanceof ImageSafetyError || error instanceof PiAPITaskUnresolved) throw error;
      if (model === taskType && error instanceof ModelUnavailable) {
        logger.warn({ taskType: model }, "PiAPI model unavailable before acceptance, trying compatibility model");
        continue;
      }
      logger.warn({
        provider: "piapi", taskType: model,
        reason: error instanceof PiAPIError ? error.reason : "task-failed",
        status: error instanceof PiAPIError ? error.status : undefined,
      }, "PiAPI image generation stopped");
      return null;
    }
  }
  return null;
}

async function attemptGeneration(
  taskType: string,
  prompt: string,
  imageUrls: string[],
  aspectRatio: string,
): Promise<Omit<GeneratedImage, "durationMs">> {
  const request: PiAPICreateRequest = {
    model: "gemini",
    task_type: taskType,
    input: {
      prompt,
      output_format: "png",
      aspect_ratio: aspectRatio,
      // 1K matches the ~1 MP primary output and is the cheaper PiAPI tier.
      resolution: "1K",
      ...(imageUrls.length > 0 ? { image_urls: imageUrls } : {}),
    },
  };

  const taskId = await createTask(request);
  logger.info(
    { provider: "piapi", taskType },
    "PiAPI task created, polling for completion",
  );

  try {
    return await readTaskImage(taskId);
  } catch (error) {
    if (error instanceof ImageSafetyError) throw error;
    throw new PiAPITaskUnresolved();
  }
}

async function readTaskImage(taskId: string): Promise<Omit<GeneratedImage, "durationMs">> {
  const completedTask = await pollTask(taskId);

  // Extract image URL from output
  const imageUrl =
    completedTask.output?.image_urls?.[0] || completedTask.output?.image_url;

  if (!imageUrl) {
    throw new PiAPITaskUnresolved();
  }

  // Download image and convert to base64
  const { base64Data, mimeType } = await retryRead(() => downloadImageAsBase64(imageUrl));
  return { base64Data, mimeType };
}

// ─── Prompt Building ────────────────────────────────────────────────────────
//
// PiAPI used to maintain its own slim system prompt for nano-banana. We've
// moved that to the per-ProjectType prompt library so the same trade-aware
// language drives both Google GenAI and PiAPI generations. Reference-photo
// edits use the camera-locked `getImageEditPrompt` and deliberately do NOT
// splice in `getImagePrompt` — per-type modules carry framing language
// ("16:9 from the curb at golden hour") that overrode the soft "keep
// angle" hint and produced reframed afters.

function buildPiAPIPrompt(
  userPrompt: string,
  context: ImageGenContext,
  hasReferencePhoto: boolean,
): string {
  return getProviderImagePrompt(userPrompt, toPromptContext(context), hasReferencePhoto);
}
