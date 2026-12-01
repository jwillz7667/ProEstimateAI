import { describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ stores: [] as { prefix: string }[], limits: [] as { store: unknown }[] }));
vi.mock("express-rate-limit", () => ({ default: (options: { store: unknown }) => { mocks.limits.push(options); return options; } }));
vi.mock("rate-limit-redis", () => ({ RedisStore: class {
  constructor(options: { prefix: string }) { mocks.stores.push(options); }
} }));
vi.mock("../config/redis", () => ({ getRedis: () => ({ call: vi.fn() }) }));
vi.mock("../config/env", () => ({ env: { NODE_ENV: "production" } }));
import "./rate-limit.middleware";
describe("rate limit store isolation", () => {
  it("keeps every limiter's counts in a distinct Redis keyspace", () => {
    expect(mocks.stores.map((store) => store.prefix)).toEqual([
      "rate-limit:global:", "rate-limit:auth:", "rate-limit:share:",
      "rate-limit:spend:ai-preview:", "rate-limit:spend:ai-estimate:",
      "rate-limit:spend:maps:", "rate-limit:spend:email:", "rate-limit:reset-email:",
    ]);
    expect(mocks.limits).toHaveLength(8);
    expect(mocks.limits.every((limit) => limit.store)).toBe(true);
  });

  it("keys paid-route limits on the signed-in account, not the IP", () => {
    const preview = mocks.limits[3] as unknown as { keyGenerator: (req: unknown) => string; max: number; windowMs: number };
    expect(preview.keyGenerator({ userId: "user-1", ip: "1.2.3.4" })).toBe("user-1");
    expect(preview.keyGenerator({ ip: "1.2.3.4" })).toBe("ip:1.2.3.4");
    expect(preview.max).toBe(15);
    expect(preview.windowMs).toBe(24 * 60 * 60 * 1000);
  });

  it("keys password-reset emails on the normalized target address", () => {
    const reset = mocks.limits[7] as unknown as { keyGenerator: (req: unknown) => string };
    expect(reset.keyGenerator({ body: { email: " Foo@Example.com " }, ip: "1.2.3.4" })).toBe("email:foo@example.com");
    expect(reset.keyGenerator({ body: {}, ip: "1.2.3.4" })).toBe("ip:1.2.3.4");
  });
});
