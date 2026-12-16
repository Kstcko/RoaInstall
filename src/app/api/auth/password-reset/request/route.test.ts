import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { consumeRateLimitAttempt } from "@/lib/rate-limit";
import { sendPasswordResetEmail } from "@/lib/email";

const { mockAfter } = vi.hoisted(() => ({ mockAfter: vi.fn() }));
const mockExecute = vi.fn();
const mockConnectionExecute = vi.fn();
const mockConnection = {
  beginTransaction: vi.fn(),
  execute: mockConnectionExecute,
  commit: vi.fn(),
  rollback: vi.fn(),
  release: vi.fn(),
};
const mockGetDatabase = vi.fn(() => ({
  execute: mockExecute,
  getConnection: vi.fn(() => mockConnection),
}));

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return { ...actual, after: mockAfter };
});

vi.mock("@/lib/db", () => ({
  getDatabase: mockGetDatabase,
}));

vi.mock("@/lib/email", () => ({
  sendPasswordResetEmail: vi.fn(),
}));

vi.mock("@/lib/csrf", () => ({
  validateCsrfToken: vi.fn(async () => true),
}));

vi.mock("@/lib/rate-limit", () => ({
  getRateLimitKey: vi.fn(() => "rate-limit-key"),
  consumeRateLimitAttempt: vi.fn(async () => true),
}));

describe("POST /api/auth/password-reset/request", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExecute.mockReset();
    mockConnectionExecute.mockReset();
    mockGetDatabase.mockClear();
    vi.mocked(consumeRateLimitAttempt).mockResolvedValue(true);
    vi.stubEnv("APP_BASE_URL", "http://localhost:3000");
    vi.stubEnv("RESEND_API_KEY", "test-api-key");
    vi.stubEnv("RESEND_FROM_EMAIL", "no-reply@example.com");
    vi.spyOn(Math, "random").mockReturnValue(0.5);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("returns the same response before account lookup and email delivery", async () => {
    const { POST } = await import("@/app/api/auth/password-reset/request/route");
    const request = new Request("http://localhost/api/auth/password-reset/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "person@example.com" }),
    });

    const response = await POST(request);

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      message: "หากอีเมลนี้มีบัญชีอยู่ ระบบจะส่งลิงก์ตั้งรหัสผ่านให้",
    });
    expect(mockAfter).toHaveBeenCalledTimes(1);
    expect(mockGetDatabase).not.toHaveBeenCalled();
  });

  it("returns the generic response when the per-email limit is reached", async () => {
    vi.mocked(consumeRateLimitAttempt).mockResolvedValueOnce(false);
    const { POST } = await import("@/app/api/auth/password-reset/request/route");
    const request = new Request("http://localhost/api/auth/password-reset/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "person@example.com" }),
    });

    const response = await POST(request);

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      message: "หากอีเมลนี้มีบัญชีอยู่ ระบบจะส่งลิงก์ตั้งรหัสผ่านให้",
    });
    expect(mockAfter).not.toHaveBeenCalled();
  });

  it("does not create a reset token or reveal account role for Intern", async () => {
    mockExecute.mockResolvedValueOnce([[], []]);
    const { POST } = await import("@/app/api/auth/password-reset/request/route");
    const request = new Request("http://localhost/api/auth/password-reset/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "intern@example.com" }),
    });

    const response = await POST(request);
    const scheduledCallback = mockAfter.mock.calls[0][0] as () => Promise<void>;
    await scheduledCallback();

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      message: "หากอีเมลนี้มีบัญชีอยู่ ระบบจะส่งลิงก์ตั้งรหัสผ่านให้",
    });
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining("r.code<>'intern'"),
      ["intern@example.com"],
    );
    expect(mockConnectionExecute).not.toHaveBeenCalled();
    expect(sendPasswordResetEmail).not.toHaveBeenCalled();
  });

  it("keeps earlier unexpired reset tokens when scheduling another email", async () => {
    mockExecute.mockResolvedValueOnce([[
      { id: "account-1", email: "person@example.com", displayName: "Person" },
    ], []]);
    mockConnectionExecute.mockResolvedValueOnce([[{ id: "account-1" }], []]);
    vi.mocked(sendPasswordResetEmail).mockResolvedValue(undefined);

    const { POST } = await import("@/app/api/auth/password-reset/request/route");
    const request = new Request("http://localhost/api/auth/password-reset/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "person@example.com" }),
    });
    const response = await POST(request);
    const scheduledCallback = mockAfter.mock.calls[0][0] as () => Promise<void>;
    await scheduledCallback();

    expect(response.status).toBe(202);
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining("r.code<>'intern'"),
      ["person@example.com"],
    );
    expect(mockConnectionExecute).toHaveBeenCalledWith(
      expect.stringContaining("r.code<>'intern'"),
      ["account-1"],
    );
    expect(sendPasswordResetEmail).toHaveBeenCalledTimes(1);
    expect(mockConnectionExecute).not.toHaveBeenCalledWith(
      expect.stringContaining("DELETE FROM user_tokens WHERE user_id=?"),
      expect.anything(),
    );
  });
});
