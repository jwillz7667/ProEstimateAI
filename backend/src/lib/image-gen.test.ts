import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { generatePreviewImage, type ImageGenContext, toPromptContext } from "./image-gen";
import { getProviderImagePrompt } from "./prompts";

const mocks = vi.hoisted(() => ({
  // Simulate a host that still has every retired setting and credential.
  env: {
    FAL_KEY: "fal-test" as string | undefined,
    GOOGLE_AI_API_KEY: "google-test",
    PIAPI_API_KEY: "piapi-test",
    IMAGE_PROVIDER_ORDER: ["google", "piapi"],
  },
  fetch: vi.fn(),
}));
vi.mock("../config/env", () => ({ env: mocks.env }));
vi.mock("../config/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const context: ImageGenContext = {
  projectType: "EXTERIOR",
  qualityTier: "premium",
  projectTitle: "Private project",
  projectDescription: "Private note",
  squareFootage: "120",
};
const request = "Paint the siding blue";
const model = "https://queue.fal.run/fal-ai/flux-2/flash";
const base = "https://queue.fal.run/fal-ai/flux-2/requests/only-fal";
const task = {
  request_id: "only-fal",
  status_url: base + "/status",
  cancel_url: base + "/cancel",
  response_url: base,
};
const outputUrl = "https://v3b.fal.media/files/mock.png";
const sourceUrl = "https://assets.example.test/private/source.png";

beforeEach(() => {
  mocks.env.FAL_KEY = "fal-test";
  mocks.fetch.mockReset().mockRejectedValue(new Error("Unexpected request"));
  vi.stubGlobal("fetch", mocks.fetch);
});
afterEach(() => vi.unstubAllGlobals());

describe("FLUX.2 Flash preview routing", () => {
  it.each([true, false])("uses only fal despite stale settings, photo present = %s", async (edit) => {
    const bytes = await sharp({
      create: { width: edit ? 768 : 1024, height: edit ? 1024 : 576, channels: 3, background: "white" },
    }).png().toBuffer();
    const photo = edit ? { base64Data: bytes.toString("base64"), mimeType: "image/png" } : undefined;
    mocks.fetch.mockResolvedValueOnce(Response.json(task))
      .mockResolvedValueOnce(Response.json({ status: "COMPLETED" }))
      .mockResolvedValueOnce(Response.json({ images: [{ url: outputUrl }], has_nsfw_concepts: [false] }))
      .mockResolvedValueOnce(new Response(bytes));

    const result = await generatePreviewImage(request, context, photo, edit ? sourceUrl : undefined);
    expect(result?.mimeType).toBe("image/png");
    expect(mocks.fetch.mock.calls.map(([url]) => url)).toEqual([
      model + (edit ? "/edit" : ""), task.status_url, task.response_url, outputUrl,
    ]);
    const body = JSON.parse(mocks.fetch.mock.calls[0][1].body);
    expect(body.prompt).toEqual(getProviderImagePrompt(request, toPromptContext(context), edit));
    expect(body.prompt).not.toContain(context.projectTitle);
    expect(body.prompt).not.toContain(context.projectDescription);
    if (edit) {
      expect(body.image_urls).toHaveLength(1);
      expect(body.image_urls[0]).toMatch(/^data:image\/png;base64,/);
      expect(body.prompt).toContain("SAME photograph");
    } else {
      expect(body).not.toHaveProperty("image_urls");
    }
    expect(JSON.stringify(mocks.fetch.mock.calls)).not.toContain(sourceUrl);
  });

  it("never renders with retired provider keys alone", async () => {
    mocks.env.FAL_KEY = undefined;
    expect(await generatePreviewImage(request, context)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects missing edit bytes and empty instructions before billing", async () => {
    expect(await generatePreviewImage(request, context, undefined, sourceUrl)).toBeNull();
    expect(await generatePreviewImage("   ", context)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([422, 429, 503])("stops without retry or fallback after HTTP %i", async (status) => {
    const error = status === 422 ? "content_policy_violation" : "unavailable";
    mocks.fetch.mockResolvedValueOnce(Response.json({ error }, { status }));
    expect(await generatePreviewImage(request, context)).toBeNull();
    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect(mocks.fetch.mock.calls[0][0]).toBe(model);
  });

  it("does not resubmit a potentially billed request after a connection failure", async () => {
    mocks.fetch.mockRejectedValueOnce(new Error("connection closed"));
    expect(await generatePreviewImage(request, context)).toBeNull();
    expect(mocks.fetch).toHaveBeenCalledOnce();
  });
});
