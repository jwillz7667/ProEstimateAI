import { z } from "zod";
import { env } from "../config/env";
import { logger } from "../config/logger";

/** Keep the legacy chat endpoint's non-reasoning behavior on its supported replacement. */
export function chatOptions(temperature: number) {
  const model = env.DEEPSEEK_MODEL;
  if (model === "deepseek-flash" || model === "deepseek-v4-flash") {
    return { model, thinking: { type: "disabled" } };
  }
  return { model, temperature };
}

export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

const count = z.number().int().nonnegative();
const usageSchema = z.object({
  prompt_tokens: count,
  completion_tokens: count,
  prompt_cache_hit_tokens: count.optional(),
});

/** Count each completion, including malformed outputs that may already be billed. */
function logTextUsage(operation: "estimate" | "materials" | "labor", value: unknown) {
  const usage = usageSchema.safeParse(value);
  if (!usage.success) return;
  logger.info({
    provider: "deepseek", model: env.DEEPSEEK_MODEL, operation,
    inputTokens: usage.data.prompt_tokens,
    outputTokens: usage.data.completion_tokens,
    cachedTokens: usage.data.prompt_cache_hit_tokens,
  }, "AI provider usage");
}

const completion = z.object({
  choices: z.array(z.object({
    message: z.object({ content: z.string().nullish() }).optional(),
    finish_reason: z.string().nullish(),
  })).min(1),
  usage: z.unknown().optional(),
});

export function firstChoice(operation: "estimate" | "materials" | "labor", payload: unknown) {
  const parsed = completion.safeParse(payload);
  if (!parsed.success) throw new Error("Invalid DeepSeek completion envelope");
  logTextUsage(operation, parsed.data.usage);
  return parsed.data.choices[0];
}
