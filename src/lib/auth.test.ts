import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";

const sessionMocks = vi.hoisted(() => ({
  execute: vi.fn(),
  getCookie: vi.fn(),
  setCookie: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDatabase: () => ({ execute: sessionMocks.execute }),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: sessionMocks.getCookie, set: sessionMocks.setCookie }),
}));

import { createSession, destroySession, hashPassword, verifyPassword } from "@/lib/auth";

describe("auth", () => {
  beforeEach(() => {
    sessionMocks.execute.mockReset().mockResolvedValue([[], []]);
    sessionMocks.getCookie.mockReset().mockReturnValue(undefined);
    sessionMocks.setCookie.mockReset();
    vi.stubEnv("SESSION_TTL_HOURS", "24");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("createSession", () => {
    it.each([
      { rememberMe: false, expectedHours: 24 },
      { rememberMe: true, expectedHours: 168 },
    ])("uses the server-side lifetime when rememberMe is $rememberMe", async ({ rememberMe, expectedHours }) => {
      await createSession("user-id", rememberMe);

      const parameters = sessionMocks.execute.mock.calls[0][1] as unknown[];
      expect(parameters[3]).toBe(expectedHours);
      expect(sessionMocks.setCookie).toHaveBeenCalledWith(
        "roainstall_session",
        expect.any(String),
        expect.objectContaining({
          httpOnly: true,
          secure: process.env.NODE_ENV === "production",
          sameSite: "lax",
          path: "/",
          maxAge: expectedHours * 60 * 60,
        }),
      );
    });

    it("caps configured session lifetimes at seven days", async () => {
      vi.stubEnv("SESSION_TTL_HOURS", "999");
      await createSession("user-id");

      const parameters = sessionMocks.execute.mock.calls[0][1] as unknown[];
      expect(parameters[3]).toBe(168);
      expect(sessionMocks.setCookie).toHaveBeenCalledWith(
        "roainstall_session",
        expect.any(String),
        expect.objectContaining({ maxAge: 168 * 60 * 60 }),
      );
    });
  });

  describe("destroySession", () => {
    it("revokes the session and expires the cookie with its security attributes", async () => {
      sessionMocks.getCookie.mockReturnValue({ value: "session-token" });

      await destroySession();

      expect(sessionMocks.execute).toHaveBeenCalledWith(
        "UPDATE auth_sessions SET revoked_at=UTC_TIMESTAMP(3) WHERE token_hash=?",
        [expect.any(String)],
      );
      expect(sessionMocks.setCookie).toHaveBeenCalledWith(
        "roainstall_session",
        "",
        expect.objectContaining({
          httpOnly: true,
          secure: process.env.NODE_ENV === "production",
          sameSite: "lax",
          path: "/",
          maxAge: 0,
          expires: new Date(0),
        }),
      );
    });

    it("expires the cookie when no session cookie exists without querying the database", async () => {
      await destroySession();

      expect(sessionMocks.execute).not.toHaveBeenCalled();
      expect(sessionMocks.setCookie).toHaveBeenCalledWith(
        "roainstall_session",
        "",
        expect.objectContaining({ httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 }),
      );
    });

    it("expires the cookie and rethrows when database revocation fails", async () => {
      sessionMocks.getCookie.mockReturnValue({ value: "session-token" });
      sessionMocks.execute.mockRejectedValueOnce(new Error("database unavailable"));

      await expect(destroySession()).rejects.toThrow("database unavailable");

      expect(sessionMocks.setCookie).toHaveBeenCalledWith(
        "roainstall_session",
        "",
        expect.objectContaining({ httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 }),
      );
    });
  });

  describe("hashPassword", () => {
    it("should hash a password and return scrypt format", async () => {
      const hashed = await hashPassword("TestPassword123!");
      expect(hashed).toMatch(/^scrypt\$[a-f0-9]+\$[a-f0-9]{128}$/);
    });

    it("should produce different hashes for the same password", async () => {
      const hash1 = await hashPassword("TestPassword123!");
      const hash2 = await hashPassword("TestPassword123!");
      expect(hash1).not.toBe(hash2);
    });
  });

  describe("verifyPassword", () => {
    it("should verify a correct password", async () => {
      const hashed = await hashPassword("TestPassword123!");
      const result = await verifyPassword("TestPassword123!", hashed);
      expect(result).toBe(true);
    });

    it("should reject a wrong password", async () => {
      const hashed = await hashPassword("TestPassword123!");
      const result = await verifyPassword("WrongPassword123!", hashed);
      expect(result).toBe(false);
    });

    it("should reject malformed hash", async () => {
      const result = await verifyPassword("password", "invalid-hash");
      expect(result).toBe(false);
    });

    it("should reject empty password", async () => {
      const hashed = await hashPassword("TestPassword123!");
      const result = await verifyPassword("", hashed);
      expect(result).toBe(false);
    });
  });
});
