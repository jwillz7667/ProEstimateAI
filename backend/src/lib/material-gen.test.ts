import { afterEach, describe, expect, it, vi } from "vitest";
import { generateLaborEstimates, generateMaterialSuggestions } from "./material-gen";
import { logger } from "../config/logger";

vi.mock("../config/env", () => ({ env: { DEEPSEEK_API_KEY: "synthetic", DEEPSEEK_MODEL: "deepseek-flash" } }));
vi.mock("../config/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const job = { projectType: "PAINTING", projectTitle: "Kitchen", qualityTier: "STANDARD" };
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); vi.useRealTimers(); });

describe("material and labor request costs", () => {
  it.each([400, 401, 402, 403, 404, 422])("does not retry a permanent rejection (HTTP %i) or log its body", async status => {
    const post = vi.fn(async () => new Response("sensitive provider detail", { status }));
    vi.stubGlobal("fetch", post);
    expect(await Promise.all([generateMaterialSuggestions("Paint", job), generateLaborEstimates(job)])).toEqual([[], []]);
    expect(post).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain("sensitive provider detail");
  });

  it("recovers from overload and records counts without logging provider content", async () => {
    vi.useFakeTimers();
    const post = vi.fn()
      .mockResolvedValueOnce(new Response("Busy", { status: 503 }))
      .mockResolvedValueOnce(Response.json({
        usage: { prompt_tokens: 502, completion_tokens: 46, prompt_cache_hit_tokens: 128, private: "test-secret" },
        choices: [{ message: { content: '{"materials":[{"name":"Roller","quantity":1,"unit":"each","estimatedCost":8}]}' } }],
      }));
    vi.stubGlobal("fetch", post);
    const result = generateMaterialSuggestions("Paint", job);
    await vi.runAllTimersAsync();
    expect((await result)[0].name).toBe("Roller");
    expect(post).toHaveBeenCalledTimes(2);
    expect(JSON.parse(post.mock.calls[1][1].body)).toMatchObject({ model: "deepseek-flash", thinking: { type: "disabled" } });
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({
      operation: "materials", provider: "deepseek", inputTokens: 502, outputTokens: 46, cachedTokens: 128,
    }), "AI provider usage");
    expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain("test-secret");
  });
});
