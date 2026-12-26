import { env } from "../config/env";
import { logger } from "../config/logger";
import { generatePreviewImageFal, ImageSafetyError } from "./fal-image-gen";
import { getImagePrompt, getProviderImagePrompt } from "./prompts";
import type { PromptContext, RecurrenceFrequency } from "./prompts/types";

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
  const tier = ctx.qualityTier?.toUpperCase();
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

export interface ReferencePhoto {
  base64Data: string;
  mimeType: string;
}

/**
 * One FLUX.2 Flash submission per preview. All failures end the attempt so
 * the caller can release its reservation without risking a second charge.
 */
export async function generatePreviewImage(
  userPrompt: string,
  context: ImageGenContext,
  referencePhoto?: ReferencePhoto,
  referenceAssetUrl?: string,
): Promise<GeneratedImage | null> {
  if (!env.FAL_KEY || !userPrompt.trim()) return null;
  // A legacy caller may still supply an asset URL. Only the photo bytes
  // can be used for an edit. Never fetch or forward the customer's URL.
  if (referenceAssetUrl !== undefined && !referencePhoto) {
    logger.warn("Reference photo unavailable for the requested edit");
    return null;
  }
  try {
    return await generatePreviewImageFal({
      prompt: getProviderImagePrompt(userPrompt, toPromptContext(context), !!referencePhoto),
      projectType: context.projectType,
      referencePhoto,
    });
  } catch (error) {
    if (!(error instanceof ImageSafetyError)) throw error;
    logger.warn({ provider: "fal" }, "Image generation stopped by provider safety checks");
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
