import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createSession, verifyPassword } from "@/lib/auth";
import { getRateLimitKey, getTrustedVercelClientIp, runLoginAttempt } from "@/lib/rate-limit";

const mockExecute = vi.fn();
const mockConnection = { execute: mockExecute } as unknown as Parameters<Parameters<typeof runLoginAttempt>[1]>[0];
const mockGetDatabase = vi.fn(() => ({
  execute: mockExecute,
  getConnection: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDatabase: mockGetDatabase,
}));

vi.mock("@/lib/csrf", () => ({
  validateCsrfToken: vi.fn(async () => true),
  setCsrfCookie: vi.fn(async () => {}),
  generateCsrfToken: vi.fn(() => "test-csrf-token"),
}));

vi.mock("@/lib/auth", () => ({
  verifyPassword: vi.fn(async (password: string, hash: string) => password === "correct-password" && hash.startsWith("scrypt$")),
  createSession: vi.fn(async () => {}),
}));

vi.mock("@/lib/rate-limit", () => ({
  getRateLimitKey: vi.fn((scope: string, identifier: string) => `${scope}:${identifier}`),
  getTrustedVercelClientIp: vi.fn(() => null),
  runLoginAttempt: vi.fn(),
}));

describe("POST /api/auth/login", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExecute.mockReset().mockResolvedValue([[], []]);
    mockGetDatabase.mockImplementation(() => ({
      execute: mockExecute,
      getConnection: vi.fn(),
    }));
    vi.mocked(runLoginAttempt).mockImplementation(async (_limits, authenticate) => {
      const value = await authenticate(mockConnection);
      return value === null ? { status: "invalid" } : { status: "success", value };
    });
    vi.mocked(createSession).mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("should return 400 for invalid body", async () => {
    const { POST } = await import("@/app/api/auth/login/route");
    const request = new Request("http://localhost/api/auth/login", {
      method: "POST",
      body: "invalid",
    });
    const response = await POST(request);
    expect(response.status).toBe(400);
  });

  it("should return 401 for wrong password", async () => {
    mockExecute
      .mockResolvedValueOnce([[{ id: "user1" }], []])
      .mockResolvedValueOnce([[{ id: "user1", password_hash: "scrypt$salt$hash" }], []]);

    const { POST } = await import("@/app/api/auth/login/route");
    const request = new Request("http://localhost/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "user1", password: "wrong-password" }),
    });
    const response = await POST(request);
    expect(response.status).toBe(401);
  });

  it("verifies a dummy password hash when the account does not exist", async () => {
    const { POST } = await import("@/app/api/auth/login/route");
    const request = new Request("http://localhost/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "unknown", password: "wrong-password" }),
    });
    const response = await POST(request);

    expect(response.status).toBe(401);
    expect(verifyPassword).toHaveBeenCalledWith("wrong-password", expect.stringMatching(/^scrypt\$0{32}\$0{128}$/));
  });

  it("uses only the trusted IP bucket for unknown accounts instead of creating identifier-specific buckets", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_SECRET", "test-auth-secret-with-at-least-32-chars");
    vi.mocked(getTrustedVercelClientIp)
      .mockReturnValueOnce("203.0.113.8")
      .mockReturnValueOnce("203.0.113.8");

    const { POST } = await import("@/app/api/auth/login/route");
    for (const username of ["unknown-one", "unknown-two"]) {
      const response = await POST(new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password: "wrong-password" }),
      }));
      expect(response.status).toBe(401);
    }

    const limitKeys = vi.mocked(runLoginAttempt).mock.calls.map(([limits]) => limits.map(limit => limit.key));
    expect(limitKeys).toEqual([
      ["login-ip:203.0.113.8"],
      ["login-ip:203.0.113.8"],
    ]);
  });

  it("uses identifier-specific fallback buckets for unknown accounts without a trusted IP", async () => {
    const { POST } = await import("@/app/api/auth/login/route");
    for (const username of ["unknown-one", "unknown-two"]) {
      await POST(new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password: "wrong-password" }),
      }));
    }

    const limitKeys = vi.mocked(runLoginAttempt).mock.calls.map(([limits]) => limits.map(limit => limit.key));
    expect(limitKeys).toEqual([
      ["login-unknown:unknown-one"],
      ["login-unknown:unknown-two"],
    ]);
  });

  it("uses the canonical account id so username and email share a limit bucket", async () => {
    mockExecute
      .mockResolvedValueOnce([[{ id: "user1" }], []])
      .mockResolvedValueOnce([[{ id: "user1", password_hash: "scrypt$salt$hash" }], []]);

    const { POST } = await import("@/app/api/auth/login/route");
    const request = new Request("http://localhost/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "user1", password: "wrong-password" }),
    });
    await POST(request);

    expect(getRateLimitKey).toHaveBeenCalledWith("login", "user1");
  });

  it("keeps an account lockout response indistinguishable from invalid credentials", async () => {
    mockExecute.mockResolvedValueOnce([[{ id: "user1" }], []]);
    vi.mocked(runLoginAttempt).mockResolvedValueOnce({
      status: "limited",
      limitKeys: ["login:user1"],
    });

    const { POST } = await import("@/app/api/auth/login/route");
    const response = await POST(new Request("http://localhost/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "user1", password: "wrong-password" }),
    }));

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง" });
  });

  it("returns a retry response when only the client IP limit is reached", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_SECRET", "test-auth-secret-with-at-least-32-chars");
    vi.mocked(getTrustedVercelClientIp).mockReturnValueOnce("203.0.113.8");
    mockExecute.mockResolvedValueOnce([[{ id: "user1" }], []]);
    vi.mocked(runLoginAttempt).mockResolvedValueOnce({
      status: "limited",
      limitKeys: ["login-ip:203.0.113.8"],
    });

    const { POST } = await import("@/app/api/auth/login/route");
    const response = await POST(new Request("http://localhost/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "user1", password: "wrong-password" }),
    }));

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("900");
  });

  it("uses the account and trusted IP limits in Vercel production", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_SECRET", "test-auth-secret-with-at-least-32-chars");
    vi.mocked(getTrustedVercelClientIp).mockReturnValueOnce("203.0.113.8");

    mockExecute
      .mockResolvedValueOnce([[{ id: "user1" }], []])
      .mockResolvedValueOnce([[{ id: "user1", password_hash: "scrypt$salt$hash" }], []]);

    const { POST } = await import("@/app/api/auth/login/route");
    const request = new Request("http://localhost/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "user1", password: "correct-password" }),
    });
    const response = await POST(request);

    expect(response.status).toBe(200);
    expect(runLoginAttempt).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ maxAttempts: 5, clearOnSuccess: true, scope: "email" }),
        expect.objectContaining({ maxAttempts: 20, scope: "ip" }),
      ]),
      expect.any(Function),
      {
        emailAttempted: "user1",
        userId: "user1",
        ipAddress: "203.0.113.8",
        userAgent: null,
      },
    );
  });

  it("fails closed when Vercel does not provide a valid client IP", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_SECRET", "test-auth-secret-with-at-least-32-chars");
    vi.mocked(getTrustedVercelClientIp).mockReturnValueOnce(null);

    const { POST } = await import("@/app/api/auth/login/route");
    const request = new Request("http://localhost/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "user1", password: "password" }),
    });
    const response = await POST(request);

    expect(response.status).toBe(503);
    expect(runLoginAttempt).not.toHaveBeenCalled();
  });

  it.each([false, true])("passes rememberMe=$rememberMe to session creation", async (rememberMe) => {
    mockExecute
      .mockResolvedValueOnce([[{ id: "user1" }], []])
      .mockResolvedValueOnce([[{ id: "user1", password_hash: "scrypt$salt$hash" }], []]);

    const { POST } = await import("@/app/api/auth/login/route");
    const request = new Request("http://localhost/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "user1", password: "correct-password", remember: rememberMe }),
    });
    const response = await POST(request);

    expect(response.status).toBe(200);
    expect(createSession).toHaveBeenCalledWith("user1", rememberMe);
  });

  it("should return 503 when database not configured", async () => {
    mockGetDatabase.mockImplementation(() => {
      throw new Error("DATABASE_NOT_CONFIGURED");
    });
    vi.mocked(runLoginAttempt).mockRejectedValueOnce(new Error("DATABASE_NOT_CONFIGURED"));

    const { POST } = await import("@/app/api/auth/login/route");
    const request = new Request("http://localhost/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "user1", password: "password" }),
    });
    const response = await POST(request);
    expect(response.status).toBe(503);
  });
});
