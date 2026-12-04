// ไฟล์นี้จำกัดจำนวนครั้งที่ล็อกอินได้ เพื่อกันการเดารหัสผ่านซ้ำ ๆ
// ถ้าผิดหลายครั้งก็จะล็อกไว้สักพักก่อนให้ลองใหม่
import "server-only";
import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import type { PoolConnection } from "mysql2/promise";
import { getDatabase } from "./db";

export type LoginRateLimit = {
  key: string;
  maxAttempts: number;
  clearOnSuccess?: boolean;
};

type LockedRateLimitRows = {
  locked: boolean;
  lockedKeys: string[];
  attempts: Map<string, number>;
};

async function maybeCleanupExpiredRateLimits(execute: (query: string) => Promise<unknown>): Promise<void> {
  if (Math.random() < 0.01) {
    try {
      await execute(
        "DELETE FROM login_attempts WHERE window_started_at < UTC_TIMESTAMP(3) - INTERVAL 1 DAY AND (locked_until IS NULL OR locked_until < UTC_TIMESTAMP(3))",
      );
    } catch (error) {
      const e = error as { name?: string; code?: string };
      console.error("[RATE_LIMIT_CLEANUP_FAILED]", {
        name: e?.name ?? "UnknownError",
        code: e?.code ?? "UNKNOWN",
      });
    }
  }
}

export type LoginAttemptResult<T> =
  | { status: "limited"; limitKeys: string[] }
  | { status: "invalid" }
  | { status: "success"; value: T };

export function getTrustedVercelClientIp(request: Request): string | null {
  if (process.env.VERCEL !== "1" || process.env.NODE_ENV !== "production") return null;
  const value = request.headers.get("x-forwarded-for")?.trim();
  if (!value || value.includes(",") || isIP(value) === 0) return null;
  return value;
}

export function getRateLimitKey(scope: string, identifier: string): string {
  const secret = process.env.AUTH_SECRET || "development-only-login-throttle-key";
  return createHmac("sha256", secret)
    .update(`${scope}\0${identifier.toLowerCase()}`)
    .digest("hex");
}

async function lockRateLimitRows(
  connection: PoolConnection,
  limits: readonly LoginRateLimit[],
): Promise<LockedRateLimitRows> {
  const orderedLimits = [...limits].sort((a, b) => a.key.localeCompare(b.key));
  const attempts = new Map<string, number>();

  for (const limit of orderedLimits) {
    if (!/^[a-f0-9]{64}$/i.test(limit.key) || !Number.isSafeInteger(limit.maxAttempts) || limit.maxAttempts < 1) {
      throw new Error("INVALID_RATE_LIMIT");
    }
    await connection.execute(
      `INSERT IGNORE INTO login_attempts (key_hash,attempts,window_started_at,locked_until)
       VALUES (?,0,UTC_TIMESTAMP(3),NULL)`,
      [limit.key],
    );
    await connection.execute(
      `UPDATE login_attempts
       SET attempts=0,window_started_at=UTC_TIMESTAMP(3),locked_until=NULL
       WHERE key_hash=? AND window_started_at < UTC_TIMESTAMP(3) - INTERVAL 15 MINUTE
         AND (locked_until IS NULL OR locked_until<=UTC_TIMESTAMP(3))`,
      [limit.key],
    );
  }

  let locked = false;
  const lockedKeys: string[] = [];
  for (const limit of orderedLimits) {
    const [rows] = await connection.execute(
      `SELECT attempts,locked_until>UTC_TIMESTAMP(3) AS locked
       FROM login_attempts WHERE key_hash=? FOR UPDATE`,
      [limit.key],
    );
    const row = (rows as { attempts: number; locked: number }[])[0];
    if (!row) throw new Error("RATE_LIMIT_ROW_MISSING");
    attempts.set(limit.key, Number(row.attempts));
    if (Number(row.locked) === 1) {
      locked = true;
      lockedKeys.push(limit.key);
    }
  }

  return { locked, lockedKeys, attempts };
}

export async function runLoginAttempt<T>(
  limits: readonly LoginRateLimit[],
  authenticate: (connection: PoolConnection) => Promise<T | null>,
): Promise<LoginAttemptResult<T>> {
  if (!limits.length) throw new Error("LOGIN_RATE_LIMITS_REQUIRED");
  const db = getDatabase();
  await maybeCleanupExpiredRateLimits(query => db.execute(query));
  const connection = await db.getConnection();
  let transactionStarted = false;
  try {
    await connection.beginTransaction();
    transactionStarted = true;
    const rows = await lockRateLimitRows(connection, limits);
    if (rows.locked) {
      await connection.commit();
      transactionStarted = false;
      return { status: "limited", limitKeys: rows.lockedKeys };
    }

    const value = await authenticate(connection);
    if (value !== null) {
      for (const limit of limits) {
        if (limit.clearOnSuccess) {
          await connection.execute("DELETE FROM login_attempts WHERE key_hash=?", [limit.key]);
        }
      }
      await connection.commit();
      transactionStarted = false;
      return { status: "success", value };
    }

    for (const limit of limits) {
      const attempts = (rows.attempts.get(limit.key) ?? 0) + 1;
      await connection.execute(
        `UPDATE login_attempts
         SET attempts=?,locked_until=IF(?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 15 MINUTE),NULL)
         WHERE key_hash=?`,
        [attempts, attempts >= limit.maxAttempts, limit.key],
      );
    }
    await connection.commit();
    transactionStarted = false;
    return { status: "invalid" };
  } catch (error) {
    if (transactionStarted) await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export async function consumeRateLimitAttempt(key: string, maxAttempts: number): Promise<boolean> {
  const db = getDatabase();
  await maybeCleanupExpiredRateLimits(query => db.execute(query));
  const connection = await db.getConnection();
  let transactionStarted = false;
  try {
    await connection.beginTransaction();
    transactionStarted = true;
    const rows = await lockRateLimitRows(connection, [{ key, maxAttempts }]);
    if (rows.locked) {
      await connection.commit();
      transactionStarted = false;
      return false;
    }

    const attempts = (rows.attempts.get(key) ?? 0) + 1;
    await connection.execute(
      `UPDATE login_attempts
       SET attempts=?,locked_until=IF(?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 15 MINUTE),NULL)
       WHERE key_hash=?`,
      [attempts, attempts >= maxAttempts, key],
    );
    await connection.commit();
    transactionStarted = false;
    return true;
  } catch (error) {
    if (transactionStarted) await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export async function isRateLimited(key: string): Promise<boolean> {
  const db = getDatabase();
  await maybeCleanupExpiredRateLimits(query => db.execute(query));
  const [rows] = await db.execute(
    "SELECT locked_until > UTC_TIMESTAMP(3) AS locked FROM login_attempts WHERE key_hash=? LIMIT 1",
    [key],
  );
  return (rows as { locked: number }[])[0]?.locked === 1;
}

export async function recordFailedAttempt(key: string, maxAttempts = 5): Promise<void> {
  await getDatabase().execute(
    `INSERT INTO login_attempts (key_hash,attempts,window_started_at,locked_until)
     VALUES (?,1,UTC_TIMESTAMP(3),NULL)
     ON DUPLICATE KEY UPDATE
       attempts=IF(window_started_at < UTC_TIMESTAMP(3) - INTERVAL 15 MINUTE,1,attempts+1),
       locked_until=IF(attempts >= ?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 15 MINUTE),locked_until),
       window_started_at=IF(window_started_at < UTC_TIMESTAMP(3) - INTERVAL 15 MINUTE,UTC_TIMESTAMP(3),window_started_at)`,
    [key, maxAttempts],
  );
}

export async function clearFailedAttempts(key: string): Promise<void> {
  await getDatabase().execute("DELETE FROM login_attempts WHERE key_hash=?", [key]);
}
