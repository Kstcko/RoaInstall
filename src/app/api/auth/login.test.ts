import { describe, it, expect, vi, beforeEach } from "vitest";

const mockExecute = vi.fn();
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
  getRateLimitKey: vi.fn(() => "rate-limit-key"),
  isRateLimited: vi.fn(async () => false),
  recordFailedAttempt: vi.fn(async () => {}),
  clearFailedAttempts: vi.fn(async () => {}),
}));

describe("POST /api/auth/login", () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
    mockExecute.mockResolvedValueOnce([
      [{ id: "user1", password_hash: "scrypt$salt$hash" }],
    ]);

    const { POST } = await import("@/app/api/auth/login/route");
    const request = new Request("http://localhost/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "user1", password: "wrong-password" }),
    });
    const response = await POST(request);
    expect(response.status).toBe(401);
  });

  it("should return 503 when database not configured", async () => {
    mockGetDatabase.mockImplementation(() => {
      throw new Error("DATABASE_NOT_CONFIGURED");
    });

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
