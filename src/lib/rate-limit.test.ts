import { describe, it, expect, vi } from "vitest";
import { getRateLimitKey } from "@/lib/rate-limit";

vi.mock("@/lib/db", () => ({
  getDatabase: vi.fn(),
}));

describe("rate-limit", () => {
  describe("getRateLimitKey", () => {
    const request = new Request("http://localhost/api/login", {
      headers: { "x-forwarded-for": "192.168.1.1, 10.0.0.1" },
    });

    it("should generate a SHA-256 hex key", () => {
      const key = getRateLimitKey(request, "login", "user1");
      expect(key).toMatch(/^[a-f0-9]{64}$/);
    });

    it("should use x-forwarded-for first IP", () => {
      const key1 = getRateLimitKey(request, "login", "user1");

      const request2 = new Request("http://localhost/api/login", {
        headers: { "x-real-ip": "192.168.1.1" },
      });
      const key2 = getRateLimitKey(request2, "login", "user1");
      expect(key1).toBe(key2);
    });

    it("should produce different keys for different scopes", () => {
      const key1 = getRateLimitKey(request, "login", "user1");
      const key2 = getRateLimitKey(request, "password-reset", "user1");
      expect(key1).not.toBe(key2);
    });

    it("should produce different keys for different identifiers", () => {
      const key1 = getRateLimitKey(request, "login", "user1");
      const key2 = getRateLimitKey(request, "login", "user2");
      expect(key1).not.toBe(key2);
    });

    it("should fall back to unknown when no IP header", () => {
      const request3 = new Request("http://localhost/api/login", {
        headers: {},
      });
      const key = getRateLimitKey(request3, "login", "user1");
      expect(key).toMatch(/^[a-f0-9]{64}$/);
    });
  });
});
