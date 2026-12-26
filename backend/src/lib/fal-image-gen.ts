import sharp from "sharp";
import { z } from "zod";
import { env } from "../config/env";
import { logger } from "../config/logger";
import { aspectRatioForProjectType } from "./image-framing";
import type { GeneratedImage, ReferencePhoto } from "./image-gen";

const QUEUE_ORIGIN = "https://queue.fal.run";
const MODEL = "fal-ai/flux-2/flash";
const LIFECYCLE_TIMEOUT_MS = 150_000;
const REQUEST_TIMEOUT_MS = 30_000;
const POLL_INTERVAL_MS = 1_000;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_JSON_BYTES = 256 * 1024;
// fal bills per megapixel; 1024*1024 (1.05 MP) risks rounding up to 2 MP.
const MAX_OUTPUT_PIXELS = 1_000_000;
const MAX_INPUT_PIXELS = 64 * 1024 * 1024;

interface ImageSize { width: number; height: number }
const taskSchema = z.object({
  request_id: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  status_url: z.string(),
  response_url: z.string(),
  cancel_url: z.string(),
});
const statusSchema = z.object({
  status: z.enum(["IN_QUEUE", "IN_PROGRESS", "COMPLETED"]),
  error: z.unknown().optional(),
  error_type: z.unknown().optional(),
});
const resultSchema = z.object({
  images: z.tuple([z.object({ url: z.string().min(1) })]),
  has_nsfw_concepts: z.tuple([z.boolean()]),
});

/** A moderation rejection is terminal. */
export class ImageSafetyError extends Error {
  constructor() {
    super("Image generation was rejected by the provider safety checks");
    this.name = "ImageSafetyError";
  }
}

class FalRequestError extends Error {
  constructor(readonly reason: string) { super(reason); }
}

/** Preserve the source ratio within fal's 512–2048 range and one billed MP. */
function imageSize(width: number, height: number): ImageSize {
  const ratio = width / height;
  const targetWidth = Math.floor(Math.sqrt(MAX_OUTPUT_PIXELS * ratio));
  const targetHeight = Math.floor(Math.sqrt(MAX_OUTPUT_PIXELS / ratio));
  if (!Number.isFinite(ratio) || targetWidth < 512 || targetHeight < 512) {
    // Extreme panoramas would require cropping or a second billed megapixel.
    throw new FalRequestError("unsupported-reference-ratio");
  }
  return { width: targetWidth, height: targetHeight };
}

/** Bind all authenticated requests, including cancellation, to this FLUX task. */
function parseTask(value: unknown) {
  const task = taskSchema.parse(value);
  const base = `${QUEUE_ORIGIN}/fal-ai/flux-2/requests/${task.request_id}`;
  if (task.status_url !== `${base}/status` || task.response_url !== base ||
      task.cancel_url !== `${base}/cancel`) {
    throw new FalRequestError("invalid-queue-url");
  }
  return task;
}

function imageUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.port || url.username || url.password
      || !(url.hostname === "fal.media" || url.hostname.endsWith(".fal.media"))) {
    throw new FalRequestError("invalid-image-url");
  }
  return url.href;
}

async function readBounded(response: Response, maxBytes: number): Promise<Buffer> {
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    throw new FalRequestError("response-too-large");
  }
  if (!response.body) throw new FalRequestError("empty-response");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        throw new FalRequestError("response-too-large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, length);
}

function isSafetyError(value: unknown): boolean {
  // Provider errors are classified, never logged: they may include user input.
  return /content_policy|content.policy|safety|nsfw|moderation/i.test(JSON.stringify(value));
}

async function requestJson(url: string, signal: AbortSignal, init?: RequestInit): Promise<unknown> {
  const response = await fetch(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    headers: {
      "Authorization": `Key ${env.FAL_KEY}`,
      "Content-Type": "application/json",
      "X-Fal-Store-IO": "0",
      ...init?.headers,
    },
  });
  const bytes = await readBounded(response, MAX_JSON_BYTES);
  let body: unknown;
  try { body = JSON.parse(bytes.toString("utf8")); }
  catch { throw new FalRequestError("invalid-json-response"); }
  if (body && typeof body === "object") {
    const errors = [
      "error" in body ? body.error : undefined,
      "error_type" in body ? body.error_type : undefined,
      "detail" in body ? body.detail : undefined,
    ];
    if (isSafetyError(errors)) throw new ImageSafetyError();
  }
  if (!response.ok) {
    throw new FalRequestError(`http-${response.status}`);
  }
  return body;
}

async function waitForPoll(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, POLL_INTERVAL_MS);
    signal.addEventListener("abort", abort, { once: true });
  });
}

/**
 * Low-cost FLUX.2 Flash generation. Reference bytes are auto-oriented and sent
 * as a data URI, so an edit never depends on public asset hosting. Ordinary
 * provider failures return null; safety rejections propagate without fallback.
 * https://fal.ai/models/fal-ai/flux-2/flash/edit/api
 */
export async function generatePreviewImageFal(options: {
  prompt: string;
  projectType: string;
  referencePhoto?: ReferencePhoto;
}): Promise<GeneratedImage | null> {
  if (!env.FAL_KEY) return null;
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Image generation timed out")), LIFECYCLE_TIMEOUT_MS);
  let task: z.infer<typeof taskSchema> | undefined;
  let completed = false;

  try {
    let size: ImageSize;
    let referenceDataUri: string | undefined;
    if (options.referencePhoto) {
      const encoded = options.referencePhoto.base64Data;
      if (encoded.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) {
        throw new FalRequestError("reference-too-large");
      }
      const source = Buffer.from(encoded, "base64");
      if (source.length > MAX_IMAGE_BYTES) throw new FalRequestError("reference-too-large");
      const metadata = await sharp(source, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
      if (!metadata.width || !metadata.height || (metadata.pages ?? 1) > 1
          || !["png", "jpeg", "webp", "heif"].includes(metadata.format)) {
        throw new FalRequestError("invalid-reference-image");
      }
      const rotated = metadata.orientation !== undefined && metadata.orientation >= 5 && metadata.orientation <= 8;
      size = imageSize(rotated ? metadata.height : metadata.width, rotated ? metadata.width : metadata.height);
      const input = await sharp(source, { limitInputPixels: MAX_INPUT_PIXELS })
        .rotate().resize(size.width, size.height, { fit: "fill" })
        .png().timeout({ seconds: 10 }).toBuffer();
      referenceDataUri = `data:image/png;base64,${input.toString("base64")}`;
    } else {
      const [width, height] = aspectRatioForProjectType(options.projectType).split(":").map(Number);
      size = imageSize(width, height);
    }
    controller.signal.throwIfAborted();

    task = parseTask(await requestJson(`${QUEUE_ORIGIN}/${MODEL}${referenceDataUri ? "/edit" : ""}`, controller.signal, {
      method: "POST",
      headers: {
        "X-Fal-Request-Start-Timeout": "120",
        "X-Fal-No-Retry": "1",
        // The normalized preview is stored locally. Expire temporary CDN files.
        "X-Fal-Object-Lifecycle-Preference": JSON.stringify({ expiration_duration_seconds: 300 }),
      },
      body: JSON.stringify({
        prompt: options.prompt,
        image_size: size,
        num_images: 1,
        enable_prompt_expansion: false,
        enable_safety_checker: true,
        output_format: "png",
        ...(referenceDataUri ? { image_urls: [referenceDataUri] } : {}),
      }),
    }));

    for (;;) {
      const status = statusSchema.parse(await requestJson(task.status_url, controller.signal));
      if (status.error || status.error_type) {
        completed = true;
        throw new FalRequestError("generation-failed");
      }
      if (status.status === "COMPLETED") { completed = true; break; }
      await waitForPoll(controller.signal);
    }

    // Require a positive, unambiguous moderation result for the one requested
    // image. A missing flag must never be interpreted as permission to publish.
    const result = resultSchema.parse(await requestJson(task.response_url, controller.signal));
    if (result.has_nsfw_concepts[0]) throw new ImageSafetyError();
    const outputUrl = result.images[0].url;
    const response = await fetch(imageUrl(outputUrl), {
      redirect: "error",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new FalRequestError("image-download-failed");
    }
    const data = await readBounded(response, MAX_IMAGE_BYTES);
    const metadata = await sharp(data, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    if (metadata.width < 512 || metadata.height < 512 || metadata.width > 2048 || metadata.height > 2048
        || !["png", "jpeg", "webp"].includes(metadata.format)
        || (metadata.pages ?? 1) > 1
        || Math.abs((metadata.width / metadata.height) / (size.width / size.height) - 1) > 0.02) {
      throw new FalRequestError("invalid-output-image");
    }
    // Fully decode, strip metadata and normalize minor provider rounding. No crop.
    const normalized = await sharp(data, { limitInputPixels: MAX_INPUT_PIXELS })
      .resize(size.width, size.height, { fit: "fill" }).png().timeout({ seconds: 10 }).toBuffer();
    controller.signal.throwIfAborted();
    const durationMs = Date.now() - startedAt;
    logger.info({ provider: "fal", durationMs, ...size }, "FLUX.2 Flash image generation succeeded");
    return { base64Data: normalized.toString("base64"), mimeType: "image/png", durationMs };
  } catch (error) {
    if (error instanceof ImageSafetyError) throw error;
    logger.warn({ provider: "fal", reason: error instanceof FalRequestError ? error.reason : "request-failed" },
      "FLUX.2 Flash image generation unavailable");
    return null;
  } finally {
    clearTimeout(timer);
    if (task?.cancel_url && !completed) {
      // Cancellation has its own small deadline after the lifecycle is aborted.
      try {
        await fetch(task.cancel_url, {
          method: "PUT",
          headers: { "Authorization": `Key ${env.FAL_KEY}` },
          signal: AbortSignal.timeout(3_000),
          redirect: "error",
        });
      } catch { /* Best effort: retain the original failure. */ }
    }
  }
}
