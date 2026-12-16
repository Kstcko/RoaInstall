import { afterEach, describe, expect, it, vi } from "vitest";
import type { PoolConnection } from "mysql2/promise";
import { getDatabase } from "@/lib/db";
import {
  clearFailedAttempts,
  consumeRateLimitAttempt,
  getRateLimitKey,
  getTrustedVercelClientIp,
  isRateLimited,
  recordFailedAttempt,
  runLoginAttempt,
} from "@/lib/rate-limit";

vi.mock("@/lib/db", () => ({ getDatabase: vi.fn() }));

type HistoryRow = {
  userId: string | null;
  emailAttempted: string;
  ipAddress: string | null;
  success: number;
  failureReason: string | null;
};

function installFakeDatabase() {
  const history: HistoryRow[] = [];
  const execute = vi.fn(async (query: string, values: unknown[] = []) => {
    if (query.includes("SELECT id FROM users WHERE id=? FOR UPDATE")) return [[], []];
    if (query.includes("SELECT COUNT(*) AS attempts FROM login_attempts")) {
      let matches = history.filter((row) => row.success === 0);
      if (query.includes("ip_address=?")) {
        matches = matches.filter((row) => row.ipAddress === values[0]);
      } else if (query.includes("WHERE user_id=?")) {
        const userId = String(values[0]);
        const allForUser = history.filter((row) => row.userId === userId);
        const resetIndex = allForUser.reduce((last, row, index) => row.success === 1 ? index : last, -1);
        matches = allForUser.slice(resetIndex + 1).filter((row) => row.success === 0);
      } else {
        const email = String(values[0]);
        const allForEmail = history.filter((row) => row.emailAttempted === email);
        const resetIndex = allForEmail.reduce((last, row, index) => row.success === 1 ? index : last, -1);
        matches = allForEmail.slice(resetIndex + 1).filter((row) => row.success === 0);
      }
      return [[{ attempts: matches.length }], []];
    }
    if (query.includes("INSERT INTO login_attempts")) {
      history.push({
        userId: values[1] == null ? null : String(values[1]),
        emailAttempted: String(values[2]),
        ipAddress: values[3] == null ? null : String(values[3]),
        success: Number(values[5]),
        failureReason: values[6] == null ? null : String(values[6]),
      });
      return [{ affectedRows: 1 }, []];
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
    execute,
    getConnection: vi.fn(async () => connection),
  } as unknown as ReturnType<typeof getDatabase>);
  return { history, execute, connection };
}

describe("rate-limit", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("generates stable HMAC keys separated by scope and identifier", () => {
    expect(getRateLimitKey("login", "User1")).toBe(getRateLimitKey("login", "user1"));
    expect(getRateLimitKey("login", "user1")).not.toBe(getRateLimitKey("password-reset", "user1"));
    expect(getRateLimitKey("login", "user1")).not.toBe(getRateLimitKey("login", "user2"));
    expect(getRateLimitKey("login", "user1")).toMatch(/^[a-f0-9]{64}$/);
  });

  it("only trusts a single valid Vercel client IP in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");
    const valid = new Request("https://example.test", { headers: { "x-forwarded-for": "203.0.113.8" } });
    const chained = new Request("https://example.test", { headers: { "x-forwarded-for": "203.0.113.8, 198.51.100.2" } });
    expect(getTrustedVercelClientIp(valid)).toBe("203.0.113.8");
    expect(getTrustedVercelClientIp(chained)).toBeNull();
  });

  it("records failed login history and limits an account after five failures", async () => {
    const { history, connection } = installFakeDatabase();
    const key = getRateLimitKey("login", "person@example.test");
    const verify = vi.fn(async () => null);
    const limits = [{ key, maxAttempts: 5, clearOnSuccess: true, scope: "email" as const }];
    const context = { emailAttempted: "person@example.test", userId: "user-1" };

    for (let attempt = 0; attempt < 5; attempt++) {
      await expect(runLoginAttempt(limits, verify, context)).resolves.toEqual({ status: "invalid" });
    }
    await expect(runLoginAttempt(limits, verify, context)).resolves.toEqual({
      status: "limited",
      limitKeys: [key],
    });

    expect(verify).toHaveBeenCalledTimes(5);
    expect(history).toHaveLength(5);
    expect(history.every((row) => row.success === 0)).toBe(true);
    expect(connection.commit).toHaveBeenCalledTimes(6);
  });

  it("limits a shared IP independently from account identifiers", async () => {
    installFakeDatabase();
    const verify = vi.fn(async () => null);
    const ip = "203.0.113.8";
    const limits = [{ key: getRateLimitKey("login-ip", ip), maxAttempts: 20, scope: "ip" as const }];
    for (let attempt = 0; attempt < 20; attempt++) {
      await expect(runLoginAttempt(limits, verify, {
        emailAttempted: `person-${attempt}@example.test`,
        ipAddress: ip,
      })).resolves.toEqual({ status: "invalid" });
    }
    await expect(runLoginAttempt(limits, verify, {
      emailAttempted: "another@example.test",
      ipAddress: ip,
    })).resolves.toMatchObject({ status: "limited" });
    expect(verify).toHaveBeenCalledTimes(20);
  });

  it("a successful login starts a fresh account failure window without deleting history", async () => {
    const { history } = installFakeDatabase();
    const key = getRateLimitKey("login", "person@example.test");
    const limits = [{ key, maxAttempts: 5, scope: "email" as const }];
    const context = { emailAttempted: "person@example.test" };
    for (let attempt = 0; attempt < 4; attempt++) {
      await runLoginAttempt(limits, async () => null, context);
    }
    await runLoginAttempt(limits, async () => ({ id: "user-1" }), context);
    for (let attempt = 0; attempt < 5; attempt++) {
      await expect(runLoginAttempt(limits, async () => null, context)).resolves.toEqual({ status: "invalid" });
    }
    expect(history.filter((row) => row.success === 1)).toHaveLength(1);
    expect(history).toHaveLength(10);
  });

  it("uses login_attempts history for generic rate-limited actions", async () => {
    const { history } = installFakeDatabase();
    const key = getRateLimitKey("password-reset", "person@example.test");
    await expect(consumeRateLimitAttempt(key, 3)).resolves.toBe(true);
    await expect(consumeRateLimitAttempt(key, 3)).resolves.toBe(true);
    await expect(consumeRateLimitAttempt(key, 3)).resolves.toBe(true);
    await expect(consumeRateLimitAttempt(key, 3)).resolves.toBe(false);
    expect(history).toHaveLength(3);
    expect(await isRateLimited(getRateLimitKey("profile-password", "user-1"))).toBe(false);
    const profileKey = getRateLimitKey("profile-password", "user-1");
    for (let attempt = 0; attempt < 5; attempt++) await recordFailedAttempt(profileKey);
    expect(await isRateLimited(profileKey)).toBe(true);
    await clearFailedAttempts(profileKey);
    expect(await isRateLimited(profileKey)).toBe(false);
  });
});
