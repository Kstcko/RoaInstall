import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { consumeRateLimitAttempt, getRateLimitKey } from "@/lib/rate-limit";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  requirePermission: vi.fn(),
  getRateLimitKey: vi.fn(),
  consumeRateLimitAttempt: vi.fn(),
  validateCsrfToken: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
  execute: vi.fn(),
  getConnection: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/permissions", () => ({ requirePermission: mocks.requirePermission }));
vi.mock("@/lib/rate-limit", () => ({
  getRateLimitKey: mocks.getRateLimitKey,
  consumeRateLimitAttempt: mocks.consumeRateLimitAttempt,
}));
vi.mock("@/lib/csrf", () => ({ validateCsrfToken: mocks.validateCsrfToken }));
vi.mock("@/lib/email", () => ({ sendPasswordResetEmail: mocks.sendPasswordResetEmail }));
vi.mock("@/lib/audit", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/db", () => ({
  getDatabase: () => ({ execute: mocks.execute, getConnection: mocks.getConnection }),
}));

const actorId = "22222222-2222-4222-8222-222222222222";
const targetId = "11111111-1111-4111-8111-111111111111";

function createRequest() {
  return new Request(`http://localhost/api/staff/users/${targetId}/password-reset`, { method: "POST" });
}

describe("POST /api/staff/users/[userId]/password-reset rate limit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "admin" });
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.getRateLimitKey.mockReturnValue("rate-key");
    mocks.consumeRateLimitAttempt.mockResolvedValue(false);
    mocks.validateCsrfToken.mockResolvedValue(true);
    vi.stubEnv("APP_BASE_URL", "http://localhost:3000");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("checks CSRF before consuming a rate-limit attempt", async () => {
    mocks.validateCsrfToken.mockResolvedValueOnce(false);
    const { POST } = await import("@/app/api/staff/users/[userId]/password-reset/route");

    const response = await POST(createRequest(), { params: Promise.resolve({ userId: targetId }) });

    expect(response.status).toBe(403);
    expect(getRateLimitKey).not.toHaveBeenCalled();
    expect(consumeRateLimitAttempt).not.toHaveBeenCalled();
  });

  it("uses the existing scope and returns 429 with Retry-After when the limit is reached", async () => {
    const { POST } = await import("@/app/api/staff/users/[userId]/password-reset/route");

    const response = await POST(createRequest(), { params: Promise.resolve({ userId: targetId }) });

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("900");
    expect(getRateLimitKey).toHaveBeenCalledWith("staff-password-reset", `${actorId}:${targetId}`);
    expect(consumeRateLimitAttempt).toHaveBeenCalledWith("rate-key", 5, "account");
    expect(mocks.execute).not.toHaveBeenCalled();
  });
});
