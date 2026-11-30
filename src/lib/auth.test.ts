import { describe, it, expect, vi } from "vitest";
import { hashPassword, verifyPassword } from "@/lib/auth";

vi.mock("@/lib/db", () => ({
  getDatabase: vi.fn(),
}));

describe("auth", () => {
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
