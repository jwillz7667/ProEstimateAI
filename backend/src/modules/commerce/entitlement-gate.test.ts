import { describe, expect, it, vi } from "vitest";
vi.mock("../../config/database", () => ({ prisma: {} }));
vi.mock("../../config/redis", () => ({ invalidateCache: vi.fn(), CacheKeys: { entitlement: (id: string) => id } }));
vi.mock("../../lib/account-trial", () => ({ readAccessEntitlement: vi.fn() }));
import { describeReopen } from "./entitlement-gate";

describe("usage-limit reopen wording", () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const later = (minutes: number) => new Date(now.getTime() + minutes * 60_000);

  it("never shows a raw timestamp", () => {
    expect(describeReopen(later(10), now)).toBe("in under an hour");
    expect(describeReopen(later(60), now)).toBe("in about 1 hour");
    expect(describeReopen(later(5 * 60 + 10), now)).toBe("in about 5 hours");
    expect(describeReopen(later(24 * 60), now)).toBe("in about 1 day");
    expect(describeReopen(later(6 * 24 * 60), now)).toBe("in about 6 days");
  });

  it("treats a reset time already passed as imminent", () => {
    expect(describeReopen(later(-5), now)).toBe("in under an hour");
  });
});
