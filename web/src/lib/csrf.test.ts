import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { generateCsrfToken, setCsrfCookie, validateCsrfToken } from "@/lib/csrf";

vi.mock("next/headers", () => {
  const store = new Map<string, string>();
  return {
    cookies: vi.fn(() => ({
      get: vi.fn((name: string) => ({ value: store.get(name) })),
      set: vi.fn((name: string, value: string) => {
        store.set(name, value);
      }),
      delete: vi.fn((name: string) => {
        store.delete(name);
      }),
    })),
  };
});

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("csrf", () => {
  describe("generateCsrfToken", () => {
    it("should generate a base64url token", () => {
      const token = generateCsrfToken();
      expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(token.length).toBeGreaterThan(20);
    });

    it("should generate unique tokens", () => {
      const token1 = generateCsrfToken();
      const token2 = generateCsrfToken();
      expect(token1).not.toBe(token2);
    });
  });

  describe("validateCsrfToken", () => {
    it("should return false when no cookie token exists", async () => {
      const request = new Request("http://localhost/api/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ _csrf: "token" }),
      });
      const result = await validateCsrfToken(request);
      expect(result).toBe(false);
    });

    it("should validate header token matching cookie", async () => {
      const token = generateCsrfToken();
      await setCsrfCookie(token);

      const request = new Request("http://localhost/api/test", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": token,
        },
        body: JSON.stringify({}),
      });
      const result = await validateCsrfToken(request);
      expect(result).toBe(true);
    });

    it("should validate body _csrf token matching cookie", async () => {
      const token = generateCsrfToken();
      await setCsrfCookie(token);

      const request = new Request("http://localhost/api/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ _csrf: token }),
      });
      const result = await validateCsrfToken(request);
      expect(result).toBe(true);
    });

    it("should reject mismatched header token", async () => {
      await setCsrfCookie("cookie-token");

      const request = new Request("http://localhost/api/test", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": "wrong-token",
        },
        body: JSON.stringify({}),
      });
      const result = await validateCsrfToken(request);
      expect(result).toBe(false);
    });

    it("should reject missing token entirely", async () => {
      await setCsrfCookie("cookie-token");

      const request = new Request("http://localhost/api/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const result = await validateCsrfToken(request);
      expect(result).toBe(false);
    });
  });
});
