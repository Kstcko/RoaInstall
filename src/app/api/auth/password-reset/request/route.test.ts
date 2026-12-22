import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  consumeRateLimitAttempts,
  getTrustedVercelClientIp,
} from "@/lib/rate-limit";
import { sendPasswordResetEmail } from "@/lib/email";
import { validateCsrfToken } from "@/lib/csrf";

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
  getRateLimitKey: vi.fn((scope: string, identifier: string) => `${scope}:${identifier}`),
  getTrustedVercelClientIp: vi.fn(() => null),
  consumeRateLimitAttempts: vi.fn(async () => true),
}));

describe("POST /api/auth/password-reset/request", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExecute.mockReset();
    mockConnectionExecute.mockReset();
    mockGetDatabase.mockClear();
    vi.mocked(consumeRateLimitAttempts).mockResolvedValue(true);
    vi.mocked(getTrustedVercelClientIp).mockReturnValue(null);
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

  it("applies per-email and global limits before scheduling delivery", async () => {
    const { POST } = await import("@/app/api/auth/password-reset/request/route");
    const request = new Request("http://localhost/api/auth/password-reset/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "person@example.com" }),
    });

    const response = await POST(request);

    expect(response.status).toBe(202);
    expect(consumeRateLimitAttempts).toHaveBeenCalledWith([
      { key: "password-reset-request:person@example.com", maxAttempts: 3, bucketScope: "email" },
      { key: "password-reset-request-global:global", maxAttempts: 500, bucketScope: "global" },
    ]);
    expect(mockAfter).toHaveBeenCalledTimes(1);
  });

  it("adds a trusted Vercel IP limit to the email and global limits", async () => {
    vi.mocked(getTrustedVercelClientIp).mockReturnValue("203.0.113.8");
    const { POST } = await import("@/app/api/auth/password-reset/request/route");
    const request = new Request("https://example.test/api/auth/password-reset/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "person@example.com" }),
    });

    const response = await POST(request);

    expect(response.status).toBe(202);
    expect(consumeRateLimitAttempts).toHaveBeenCalledWith([
      { key: "password-reset-request:person@example.com", maxAttempts: 3, bucketScope: "email" },
      { key: "password-reset-request-global:global", maxAttempts: 500, bucketScope: "global" },
      { key: "password-reset-request-ip:203.0.113.8", maxAttempts: 10, bucketScope: "ip" },
    ]);
  });

  it("fails closed in Vercel production when no trusted client IP is available", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_SECRET", "test-auth-secret-for-rate-limit");
    const { POST } = await import("@/app/api/auth/password-reset/request/route");
    const request = new Request("https://example.test/api/auth/password-reset/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "person@example.com" }),
    });

    const response = await POST(request);

    expect(response.status).toBe(503);
    expect(consumeRateLimitAttempts).not.toHaveBeenCalled();
    expect(mockAfter).not.toHaveBeenCalled();
  });

  it("returns the generic response when any rate-limit bucket is reached", async () => {
    vi.mocked(consumeRateLimitAttempts).mockResolvedValueOnce(false);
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

  it("reports invalid JSON at the parsing stage without continuing to CSRF or rate limits", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await import("@/app/api/auth/password-reset/request/route");
    const request = new Request("http://localhost/api/auth/password-reset/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{",
    });

    const response = await POST(request);

    expect(response.status).toBe(400);
    expect(errorLog).toHaveBeenCalledWith("[PASSWORD_RESET_REQUEST_FAILED]", {
      stage: "parse_json",
      name: "SyntaxError",
      code: "INVALID_JSON",
    });
    expect(consumeRateLimitAttempts).not.toHaveBeenCalled();
  });

  it("reports invalid environment configuration at the environment stage without logging values", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await import("@/app/api/auth/password-reset/request/route");
    const request = new Request("http://localhost/api/auth/password-reset/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "person@example.com" }),
    });

    const response = await POST(request);

    expect(response.status).toBe(503);
    expect(errorLog).toHaveBeenCalledWith("[PASSWORD_RESET_REQUEST_FAILED]", {
      stage: "environment_config",
      name: "Error",
      code: "PASSWORD_RESET_EMAIL_NOT_CONFIGURED",
    });
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain("test-api-key");
    expect(consumeRateLimitAttempts).not.toHaveBeenCalled();
  });

  it("reports CSRF validation exceptions at the CSRF stage", async () => {
    vi.mocked(validateCsrfToken).mockRejectedValueOnce(new Error("secret-bearing internal details"));
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await import("@/app/api/auth/password-reset/request/route");
    const request = new Request("http://localhost/api/auth/password-reset/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "person@example.com" }),
    });

    const response = await POST(request);

    expect(response.status).toBe(503);
    expect(errorLog).toHaveBeenCalledWith("[PASSWORD_RESET_REQUEST_FAILED]", {
      stage: "csrf_validation",
      name: "Error",
      code: "CSRF_VALIDATION_FAILED",
    });
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain("secret-bearing");
    expect(consumeRateLimitAttempts).not.toHaveBeenCalled();
  });

  it("reports email provider failures separately without logging error messages", async () => {
    mockExecute.mockResolvedValueOnce([[
      { id: "account-1", email: "person@example.com", displayName: "Person" },
    ], []]);
    mockConnectionExecute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT u.id FROM users")) return [[{ id: "account-1" }], []];
      return [{ affectedRows: 1 }, []];
    });
    vi.mocked(sendPasswordResetEmail).mockRejectedValueOnce(
      Object.assign(new Error("sensitive provider response"), { code: "UNSAFE_SECRET" }),
    );
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await import("@/app/api/auth/password-reset/request/route");
    const request = new Request("http://localhost/api/auth/password-reset/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "person@example.com" }),
    });

    await POST(request);
    const scheduledCallback = mockAfter.mock.calls[0][0] as () => Promise<void>;
    await scheduledCallback();

    expect(errorLog).toHaveBeenCalledWith("[PASSWORD_RESET_REQUEST_FAILED]", {
      stage: "email_provider",
      name: "Error",
      code: "EMAIL_PROVIDER_FAILED",
    });
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain("sensitive provider response");
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain("UNSAFE_SECRET");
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
