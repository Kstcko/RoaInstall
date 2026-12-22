import { afterEach, describe, expect, it, vi } from "vitest";
import { getDatabase } from "@/lib/db";
import {
  consumeRateLimitAttempt,
  consumeRateLimitAttempts,
  getRateLimitKey,
  getTrustedVercelClientIp,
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

function installFakeDatabase(options: { separateConnections?: boolean } = {}) {
  const history: HistoryRow[] = [];
  const lockRows = new Set<string>();
  const lockQueues = new Map<string, Promise<void>>();
  const heldLocks = new Map<number, Array<() => void>>();
  const createdLocks = new Map<number, string[]>();
  const transactionRows = new Map<number, HistoryRow[]>();
  const connections: Array<{
    beginTransaction: ReturnType<typeof vi.fn>;
    execute: ReturnType<typeof vi.fn>;
    commit: ReturnType<typeof vi.fn>;
    rollback: ReturnType<typeof vi.fn>;
    release: ReturnType<typeof vi.fn>;
  }> = [];
  let nextConnectionId = 0;
  let deadlocksRemaining = 0;

  async function acquireLock(connectionId: number, key: string) {
    const previous = lockQueues.get(key) ?? Promise.resolve();
    let releaseCurrent!: () => void;
    const current = new Promise<void>((resolve) => {
      releaseCurrent = resolve;
    });
    const tail = previous.then(() => current);
    lockQueues.set(key, tail);
    await previous;
    const connectionLocks = heldLocks.get(connectionId) ?? [];
    connectionLocks.push(() => {
      releaseCurrent();
      if (lockQueues.get(key) === tail) lockQueues.delete(key);
    });
    heldLocks.set(connectionId, connectionLocks);
  }

  function releaseLocks(connectionId: number) {
    const connectionLocks = heldLocks.get(connectionId) ?? [];
    while (connectionLocks.length) connectionLocks.pop()?.();
    heldLocks.delete(connectionId);
  }

  const execute = vi.fn(async (query: string, values: unknown[] = [], connectionId = 0) => {
    if (query.includes("SELECT id FROM users WHERE id=? FOR UPDATE")) return [[], []];
    if (query.includes("INSERT INTO rate_limit_locks")) {
      if (deadlocksRemaining > 0) {
        deadlocksRemaining -= 1;
        throw Object.assign(new Error("deadlock"), { code: "ER_LOCK_DEADLOCK", errno: 1213 });
      }
      const key = `${String(values[0])}:${String(values[1])}`;
      if (!lockRows.has(key)) {
        lockRows.add(key);
        createdLocks.get(connectionId)?.push(key);
      }
      return [{ affectedRows: 1 }, []];
    }
    if (query.includes("SELECT scope FROM rate_limit_locks")) {
      const key = `${String(values[0])}:${String(values[1])}`;
      await acquireLock(connectionId, key);
      if (!lockRows.has(key)) {
        lockRows.add(key);
        createdLocks.get(connectionId)?.push(key);
      }
      return [[{ scope: values[0] }], []];
    }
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
      const row = {
        userId: values[1] == null ? null : String(values[1]),
        emailAttempted: String(values[2]),
        ipAddress: values[3] == null ? null : String(values[3]),
        success: Number(values[5]),
        failureReason: values[6] == null ? null : String(values[6]),
      };
      history.push(row);
      transactionRows.get(connectionId)?.push(row);
      return [{ affectedRows: 1 }, []];
    }
    throw new Error(`Unexpected SQL in rate-limit test: ${query}`);
  });

  function createConnection() {
    const connectionId = ++nextConnectionId;
    const connection = {
      beginTransaction: vi.fn(async () => {
        createdLocks.set(connectionId, []);
        transactionRows.set(connectionId, []);
      }),
      execute: vi.fn((query: string, values: unknown[] = []) => execute(query, values, connectionId)),
      commit: vi.fn(async () => {
        createdLocks.delete(connectionId);
        transactionRows.delete(connectionId);
        releaseLocks(connectionId);
      }),
      rollback: vi.fn(async () => {
        for (const key of createdLocks.get(connectionId) ?? []) lockRows.delete(key);
        for (const row of transactionRows.get(connectionId) ?? []) {
          const index = history.indexOf(row);
          if (index >= 0) history.splice(index, 1);
        }
        createdLocks.delete(connectionId);
        transactionRows.delete(connectionId);
        releaseLocks(connectionId);
      }),
      release: vi.fn(),
    };
    connections.push(connection);
    return connection;
  }

  const connection = createConnection();
  const getConnection = vi.fn(async () => options.separateConnections ? createConnection() : connection);
  vi.mocked(getDatabase).mockReturnValue({
    execute,
    getConnection,
  } as unknown as ReturnType<typeof getDatabase>);
  return {
    history,
    lockRows,
    execute,
    connection,
    connections,
    getConnection,
    setDeadlocksRemaining: (count: number) => {
      deadlocksRemaining = count;
    },
  };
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
    const ipv6 = new Request("https://example.test", { headers: { "x-forwarded-for": "2001:db8::8" } });
    expect(getTrustedVercelClientIp(valid)).toBe("203.0.113.8");
    expect(getTrustedVercelClientIp(ipv6)).toBe("2001:db8::8");
  });

  it.each(["not-an-ip", "203.0.113.8, 198.51.100.2", ""])("rejects malformed or chained IP headers: %s", (value) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");
    const request = new Request("https://example.test", { headers: { "x-forwarded-for": value } });
    expect(getTrustedVercelClientIp(request)).toBeNull();
  });

  it("does not trust forwarding headers outside Vercel production", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VERCEL", "");
    const request = new Request("http://localhost", {
      headers: { "x-forwarded-for": "203.0.113.8", "x-real-ip": "203.0.113.8" },
    });
    expect(getTrustedVercelClientIp(request)).toBeNull();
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
    const { history, connection } = installFakeDatabase();
    const key = getRateLimitKey("password-reset", "person@example.test");
    await expect(consumeRateLimitAttempt(key, 3)).resolves.toBe(true);
    await expect(consumeRateLimitAttempt(key, 3)).resolves.toBe(true);
    await expect(consumeRateLimitAttempt(key, 3)).resolves.toBe(true);
    await expect(consumeRateLimitAttempt(key, 3)).resolves.toBe(false);
    expect(history).toHaveLength(3);
    expect(connection.beginTransaction).toHaveBeenCalledTimes(4);
    expect(connection.commit).toHaveBeenCalledTimes(4);
    expect(await consumeRateLimitAttempt(
      getRateLimitKey("profile-password", "user-1"),
      5,
      "account",
    )).toBe(true);
    expect(history).toHaveLength(4);
  });

  it("consumes multiple rate-limit buckets together and does not partially consume blocked requests", async () => {
    const { history, connection } = installFakeDatabase();
    const emailKey = getRateLimitKey("password-reset-request", "person@example.test");
    const ipKey = getRateLimitKey("password-reset-request-ip", "203.0.113.8");
    const globalKey = getRateLimitKey("password-reset-request-global", "global");
    const limits = [
      { key: emailKey, maxAttempts: 3 },
      { key: ipKey, maxAttempts: 1 },
      { key: globalKey, maxAttempts: 500 },
    ];

    await expect(consumeRateLimitAttempts(limits)).resolves.toBe(true);
    await expect(consumeRateLimitAttempts(limits)).resolves.toBe(false);

    expect(history.map((row) => row.emailAttempted)).toEqual([emailKey, ipKey, globalKey].sort());
    expect(connection.beginTransaction).toHaveBeenCalledTimes(2);
    expect(connection.commit).toHaveBeenCalledTimes(2);
  });

  it("creates and reuses a lock row before counting each bucket", async () => {
    const { lockRows, execute } = installFakeDatabase();
    const key = getRateLimitKey("password-reset", "person@example.test");

    await expect(consumeRateLimitAttempt(key, 3, "email")).resolves.toBe(true);
    await expect(consumeRateLimitAttempt(key, 3, "email")).resolves.toBe(true);

    const queries = execute.mock.calls.map(([query]) => query);
    expect(queries.filter((query) => query.includes("INSERT INTO rate_limit_locks"))).toHaveLength(2);
    expect(queries.filter((query) => query.includes("SELECT scope FROM rate_limit_locks"))).toHaveLength(2);
    expect(lockRows).toEqual(new Set([`email:${key}`]));
    expect(queries.findIndex((query) => query.includes("SELECT COUNT(*)"))).toBeGreaterThan(
      queries.findIndex((query) => query.includes("SELECT scope FROM rate_limit_locks")),
    );
    expect(execute.mock.calls
      .filter(([query]) => query.includes("INSERT INTO rate_limit_locks"))
      .every(([, values]) => /^[a-f0-9]{64}$/.test(String(values?.[1])))).toBe(true);
  });

  it("serializes concurrent mocked requests so only the configured limit is consumed", async () => {
    const { history, getConnection } = installFakeDatabase({ separateConnections: true });
    const key = getRateLimitKey("password-reset", "person@example.test");

    const results = await Promise.all(
      Array.from({ length: 8 }, () => consumeRateLimitAttempt(key, 3, "email")),
    );

    expect(results.filter(Boolean)).toHaveLength(3);
    expect(history).toHaveLength(3);
    expect(getConnection).toHaveBeenCalledTimes(8);
  });

  it("rolls back attempt and newly-created lock rows when the operation fails", async () => {
    const { connection, history, lockRows } = installFakeDatabase();
    const key = getRateLimitKey("login", "person@example.test");

    await expect(runLoginAttempt(
      [{ key, maxAttempts: 5, bucketScope: "email" }],
      async () => {
        throw new Error("credential backend unavailable");
      },
      { emailAttempted: "person@example.test" },
    )).rejects.toThrow("credential backend unavailable");

    expect(connection.rollback).toHaveBeenCalledOnce();
    expect(history).toHaveLength(0);
    expect(lockRows.size).toBe(0);
  });

  it("retries deadlocks a bounded number of times", async () => {
    const { getConnection, setDeadlocksRemaining } = installFakeDatabase();
    setDeadlocksRemaining(1);
    const key = getRateLimitKey("login", "person@example.test");

    await expect(consumeRateLimitAttempt(key, 5)).resolves.toBe(true);
    expect(getConnection).toHaveBeenCalledTimes(2);

    setDeadlocksRemaining(10);
    await expect(consumeRateLimitAttempt(key, 5)).rejects.toMatchObject({ code: "ER_LOCK_DEADLOCK" });
    expect(getConnection).toHaveBeenCalledTimes(5);
  });

  it("rejects invalid multi-bucket limits before opening a database connection", async () => {
    const { getConnection } = installFakeDatabase();

    await expect(consumeRateLimitAttempts([])).rejects.toThrow("INVALID_RATE_LIMIT");
    await expect(consumeRateLimitAttempts([
      { key: "invalid", maxAttempts: 1 },
    ])).rejects.toThrow("INVALID_RATE_LIMIT");
    expect(getConnection).not.toHaveBeenCalled();
  });

  it("enforces independent attempt limits for staff reset requests", async () => {
    const { history } = installFakeDatabase();
    const key = getRateLimitKey("staff-password-reset", "admin:target");
    for (let attempt = 0; attempt < 5; attempt++) {
      await expect(consumeRateLimitAttempt(key, 5)).resolves.toBe(true);
    }
    await expect(consumeRateLimitAttempt(key, 5)).resolves.toBe(false);
    expect(history).toHaveLength(5);
  });

});
