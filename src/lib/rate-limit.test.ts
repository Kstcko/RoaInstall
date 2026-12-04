import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import type { PoolConnection } from "mysql2/promise";
import { getDatabase } from "@/lib/db";
import {
  consumeRateLimitAttempt,
  getRateLimitKey,
  getTrustedVercelClientIp,
  runLoginAttempt,
} from "@/lib/rate-limit";

vi.mock("@/lib/db", () => ({
  getDatabase: vi.fn(),
}));

type AttemptRow = {
  attempts: number;
  lockedUntil: number | null;
  windowStartedAt: number;
};

function installFakeDatabase() {
  const rows = new Map<string, AttemptRow>();
  const now = Date.now();
  const poolExecute = vi.fn(async () => [[], []]);
  const execute = vi.fn(async (query: string, values: unknown[] = []) => {
    const key = String(values[0] ?? "");
    if (query.includes("INSERT IGNORE INTO login_attempts")) {
      if (!rows.has(key)) rows.set(key, { attempts: 0, lockedUntil: null, windowStartedAt: now });
      return [[], []];
    }
    if (query.includes("SET attempts=0,window_started_at=UTC_TIMESTAMP(3)")) {
      const row = rows.get(key);
      if (row && row.windowStartedAt < now - 15 * 60_000 && (row.lockedUntil === null || row.lockedUntil <= now)) {
        row.attempts = 0;
        row.windowStartedAt = now;
        row.lockedUntil = null;
      }
      return [[], []];
    }
    if (query.includes("SELECT attempts,locked_until>UTC_TIMESTAMP(3) AS locked")) {
      const row = rows.get(key);
      return [[{ attempts: row?.attempts ?? 0, locked: row?.lockedUntil && row.lockedUntil > now ? 1 : 0 }], []];
    }
    if (query.includes("SET attempts=?,locked_until=IF")) {
      const attempts = Number(values[0]);
      const shouldLock = Boolean(values[1]);
      const row = rows.get(String(values[2]));
      if (row) {
        row.attempts = attempts;
        row.lockedUntil = shouldLock ? now + 15 * 60_000 : null;
      }
      return [[], []];
    }
    if (query.includes("DELETE FROM login_attempts")) {
      if (query.includes("window_started_at")) return [[], []];
      rows.delete(key);
      return [[], []];
    }
    throw new Error(`Unexpected SQL in rate-limit test: ${query}`);
  });
  const connection = {
    beginTransaction: vi.fn(async () => {}),
    commit: vi.fn(async () => {}),
    rollback: vi.fn(async () => {}),
    release: vi.fn(),
    execute,
  } as unknown as PoolConnection;
  vi.mocked(getDatabase).mockReturnValue({
    execute: poolExecute,
    getConnection: vi.fn(async () => connection),
  } as unknown as ReturnType<typeof getDatabase>);
  return { rows, execute, poolExecute, connection };
}

describe("rate-limit", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("getRateLimitKey", () => {
    it("should generate a SHA-256 hex key", () => {
      const key = getRateLimitKey("login", "user1");
      expect(key).toMatch(/^[a-f0-9]{64}$/);
    });

    it("should produce different keys for different scopes", () => {
      const key1 = getRateLimitKey("login", "user1");
      const key2 = getRateLimitKey("password-reset", "user1");
      expect(key1).not.toBe(key2);
    });

    it("should produce different keys for different identifiers", () => {
      const key1 = getRateLimitKey("login", "user1");
      const key2 = getRateLimitKey("login", "user2");
      expect(key1).not.toBe(key2);
    });

    it("should normalize account identifiers", () => {
      expect(getRateLimitKey("login", "User1")).toBe(
        getRateLimitKey("login", "user1"),
      );
    });
  });

  describe("getTrustedVercelClientIp", () => {
    beforeEach(() => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("VERCEL", "1");
    });

    it.each(["203.0.113.8", "2001:db8::8"])("accepts a valid Vercel client IP: %s", (ip) => {
      const request = new Request("https://example.test/api/auth/login", {
        headers: { "x-forwarded-for": ip },
      });
      expect(getTrustedVercelClientIp(request)).toBe(ip);
    });

    it.each(["not-an-ip", "203.0.113.8, 198.51.100.2", ""])("rejects malformed or chained IP headers: %s", (value) => {
      const request = new Request("https://example.test/api/auth/login", {
        headers: { "x-forwarded-for": value },
      });
      expect(getTrustedVercelClientIp(request)).toBeNull();
    });

    it("does not trust client-supplied forwarding headers in local development", () => {
      vi.stubEnv("VERCEL", "");
      const request = new Request("http://localhost/api/auth/login", {
        headers: {
          "x-forwarded-for": "203.0.113.8",
          "x-real-ip": "203.0.113.8",
        },
      });
      expect(getTrustedVercelClientIp(request)).toBeNull();
    });
  });

  describe("database-backed attempts", () => {
    it("occasionally removes expired rate-limit rows during an attempt", async () => {
      const { poolExecute } = installFakeDatabase();
      const randomSpy = vi.spyOn(Math, "random").mockReturnValueOnce(0);

      try {
        await runLoginAttempt(
          [{ key: getRateLimitKey("login", "user@example.com"), maxAttempts: 5 }],
          async () => null,
        );
      } finally {
        randomSpy.mockRestore();
      }

      expect(poolExecute).toHaveBeenCalledWith(
        expect.stringContaining("DELETE FROM login_attempts WHERE window_started_at"),
      );
    });

    it("locks an account after five failed logins", async () => {
      const { connection } = installFakeDatabase();
      const accountKey = getRateLimitKey("login", "user@example.com");
      const verify = vi.fn(async () => null);

      for (let attempt = 0; attempt < 5; attempt++) {
        await expect(runLoginAttempt(
          [{ key: accountKey, maxAttempts: 5, clearOnSuccess: true }],
          verify,
        )).resolves.toEqual({ status: "invalid" });
      }
      await expect(runLoginAttempt(
        [{ key: accountKey, maxAttempts: 5, clearOnSuccess: true }],
        verify,
      )).resolves.toEqual({ status: "limited", limitKeys: [accountKey] });

      expect(verify).toHaveBeenCalledTimes(5);
      expect(connection.execute).toHaveBeenCalledWith(
        expect.stringContaining("FOR UPDATE"),
        [accountKey],
      );
    });

    it("limits a shared client IP at twenty failures while keeping other IP buckets independent", async () => {
      installFakeDatabase();
      const verify = vi.fn(async () => null);
      const firstIpKey = getRateLimitKey("login-ip", "203.0.113.8");

      for (let attempt = 0; attempt < 20; attempt++) {
        await expect(runLoginAttempt([
          { key: getRateLimitKey("login", `user-${attempt}`), maxAttempts: 5, clearOnSuccess: true },
          { key: firstIpKey, maxAttempts: 20 },
        ], verify)).resolves.toEqual({ status: "invalid" });
      }
      await expect(runLoginAttempt([
        { key: getRateLimitKey("login", "user-over-limit"), maxAttempts: 5, clearOnSuccess: true },
        { key: firstIpKey, maxAttempts: 20 },
      ], verify)).resolves.toEqual({ status: "limited", limitKeys: [firstIpKey] });

      await expect(runLoginAttempt([
        { key: getRateLimitKey("login", "user-other-ip"), maxAttempts: 5, clearOnSuccess: true },
        { key: getRateLimitKey("login-ip", "198.51.100.9"), maxAttempts: 20 },
      ], verify)).resolves.toEqual({ status: "invalid" });
    });

    it("consumes at most three reset requests per email and serializes each attempt transactionally", async () => {
      const { connection } = installFakeDatabase();
      const key = getRateLimitKey("password-reset-request", "user@example.com");

      await expect(consumeRateLimitAttempt(key, 3)).resolves.toBe(true);
      await expect(consumeRateLimitAttempt(key, 3)).resolves.toBe(true);
      await expect(consumeRateLimitAttempt(key, 3)).resolves.toBe(true);
      await expect(consumeRateLimitAttempt(key, 3)).resolves.toBe(false);

      expect(connection.beginTransaction).toHaveBeenCalledTimes(4);
      expect(connection.execute).toHaveBeenCalledWith(expect.stringContaining("FOR UPDATE"), [key]);
    });

    it("allows five staff reset attempts and blocks the next one transactionally", async () => {
      const { connection } = installFakeDatabase();
      const key = getRateLimitKey("staff-password-reset", "admin:target");

      for (let attempt = 0; attempt < 5; attempt++) {
        await expect(consumeRateLimitAttempt(key, 5)).resolves.toBe(true);
      }
      await expect(consumeRateLimitAttempt(key, 5)).resolves.toBe(false);

      expect(connection.beginTransaction).toHaveBeenCalledTimes(6);
      expect(connection.execute).toHaveBeenCalledWith(expect.stringContaining("FOR UPDATE"), [key]);
    });
  });
});
