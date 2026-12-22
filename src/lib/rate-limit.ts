// ใช้ประวัติ login_attempts ร่วมกับ rate_limit_locks เพื่อ serialize แต่ละ bucket
import "server-only";
import { createHmac, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import type { PoolConnection } from "mysql2/promise";
import { getDatabase } from "./db";

export type LoginRateLimit = {
  key: string;
  maxAttempts: number;
  clearOnSuccess?: boolean;
  scope?: "email" | "ip";
  bucketScope?: RateLimitBucketScope;
};

export type RateLimitBucketScope = "account" | "email" | "global" | "ip";

export type LoginAttemptContext = {
  emailAttempted: string;
  userId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
};

type AttemptCountRow = { attempts: number };
type RateLimitLockRow = { scope: RateLimitBucketScope };

export type LoginAttemptResult<T> =
  | { status: "limited"; limitKeys: string[] }
  | { status: "invalid" }
  | { status: "success"; value: T };

const RATE_LIMIT_BUCKET_SCOPES: readonly RateLimitBucketScope[] = ["account", "email", "global", "ip"];
const MAX_DEADLOCK_RETRIES = 2;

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

function getBucketScope(limit: LoginRateLimit, context: LoginAttemptContext): RateLimitBucketScope {
  if (limit.bucketScope) return limit.bucketScope;
  if (limit.scope === "ip") return "ip";
  return context.userId ? "account" : "email";
}

function validateLimits(limits: readonly LoginRateLimit[]): void {
  if (!Array.isArray(limits) || limits.length === 0 ||
      limits.some((limit) => !limit || typeof limit.key !== "string" ||
        !/^[a-f0-9]{64}$/i.test(limit.key) ||
        !Number.isSafeInteger(limit.maxAttempts) || limit.maxAttempts < 1 ||
        (limit.scope !== undefined && limit.scope !== "email" && limit.scope !== "ip") ||
        (limit.bucketScope !== undefined && !RATE_LIMIT_BUCKET_SCOPES.includes(limit.bucketScope))) ||
      new Set(limits.map((limit) => limit.key)).size !== limits.length) {
    throw new Error("INVALID_RATE_LIMIT");
  }
}

async function countRecentFailures(
  execute: (query: string, values: (string | number | null)[]) => Promise<unknown>,
  scope: "email" | "ip",
  identifier: string,
  userId?: string | null,
): Promise<number> {
  const query = scope === "ip"
    ? `SELECT COUNT(*) AS attempts FROM login_attempts
       WHERE ip_address=? AND success=0
         AND attempted_at>=UTC_TIMESTAMP(3)-INTERVAL 15 MINUTE`
    : userId
      ? `SELECT COUNT(*) AS attempts FROM login_attempts
         WHERE user_id=? AND success=0
           AND attempted_at>=UTC_TIMESTAMP(3)-INTERVAL 15 MINUTE
           AND attempted_at>COALESCE(
             (SELECT MAX(attempted_at) FROM login_attempts
              WHERE user_id=? AND success=1),
             '1970-01-01 00:00:00'
           )`
      : `SELECT COUNT(*) AS attempts FROM login_attempts
         WHERE email_attempted=? AND success=0
           AND attempted_at>=UTC_TIMESTAMP(3)-INTERVAL 15 MINUTE
           AND attempted_at>COALESCE(
             (SELECT MAX(attempted_at) FROM login_attempts
              WHERE email_attempted=? AND success=1),
             '1970-01-01 00:00:00'
           )`;
  const values = scope === "ip" ? [identifier] : [userId ?? identifier, userId ?? identifier];
  const [rows] = await execute(query, values) as [AttemptCountRow[], unknown];
  return Number(rows[0]?.attempts ?? 0);
}

async function lockRateLimitBuckets(
  connection: PoolConnection,
  limits: readonly LoginRateLimit[],
  context: LoginAttemptContext,
): Promise<LoginRateLimit[]> {
  const applicableLimits = limits
    .filter((limit) => (limit.scope ?? "email") === "ip"
      ? Boolean(context.ipAddress)
      : Boolean(context.emailAttempted))
    .sort((left, right) => {
      const scopeOrder = getBucketScope(left, context).localeCompare(getBucketScope(right, context));
      return scopeOrder || left.key.localeCompare(right.key);
    });

  for (const limit of applicableLimits) {
    const scope = getBucketScope(limit, context);
    await connection.execute(
      `INSERT INTO rate_limit_locks (scope,bucket_key) VALUES (?,?)
       ON DUPLICATE KEY UPDATE bucket_key=bucket_key`,
      [scope, limit.key],
    );
    const [rows] = await connection.execute(
      "SELECT scope FROM rate_limit_locks WHERE scope=? AND bucket_key=? FOR UPDATE",
      [scope, limit.key],
    );
    if (!(rows as RateLimitLockRow[]).length) {
      throw new Error("RATE_LIMIT_LOCK_ROW_MISSING");
    }
  }

  return applicableLimits;
}

async function insertAttempt(
  connection: PoolConnection,
  context: LoginAttemptContext,
  success: boolean,
  failureReason: string | null,
): Promise<void> {
  await connection.execute(
    `INSERT INTO login_attempts
     (id,user_id,email_attempted,ip_address,user_agent,success,failure_reason)
     VALUES (?,?,?,?,?,?,?)`,
    [
      randomUUID(),
      context.userId ?? null,
      context.emailAttempted.slice(0, 254),
      context.ipAddress ?? null,
      context.userAgent?.slice(0, 500) ?? null,
      success ? 1 : 0,
      failureReason,
    ],
  );
}

export async function runRateLimitedAttemptInTransaction<T>(
  connection: PoolConnection,
  limits: readonly LoginRateLimit[],
  authenticate: (connection: PoolConnection) => Promise<T | null>,
  context: LoginAttemptContext,
  failureReason = "invalid_credentials",
): Promise<LoginAttemptResult<T>> {
  if (!limits.length) throw new Error("LOGIN_RATE_LIMITS_REQUIRED");
  validateLimits(limits);
  const applicableLimits = await lockRateLimitBuckets(connection, limits, context);
  const lockedKeys: string[] = [];

  for (const limit of applicableLimits) {
    const scope = limit.scope ?? "email";
    const identifier = scope === "ip" ? context.ipAddress : context.emailAttempted;
    if (!identifier) continue;
    const attempts = await countRecentFailures(
      (query, values) => connection.execute(query, values),
      scope,
      identifier,
      context.userId,
    );
    if (attempts >= limit.maxAttempts) lockedKeys.push(limit.key);
  }

  if (lockedKeys.length) return { status: "limited", limitKeys: lockedKeys };

  const value = await authenticate(connection);
  if (value !== null) {
    await insertAttempt(connection, context, true, null);
    return { status: "success", value };
  }

  await insertAttempt(connection, context, false, failureReason);
  return { status: "invalid" };
}

function isDeadlockError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; errno?: unknown };
  return candidate.code === "ER_LOCK_DEADLOCK" || Number(candidate.errno) === 1213;
}

async function withRateLimitTransaction<T>(
  operation: (connection: PoolConnection) => Promise<T>,
): Promise<T> {
  const db = getDatabase();

  for (let attempt = 0; attempt <= MAX_DEADLOCK_RETRIES; attempt += 1) {
    const connection = await db.getConnection();
    let transactionStarted = false;
    let commitAttempted = false;

    try {
      await connection.beginTransaction();
      transactionStarted = true;
      const result = await operation(connection);
      commitAttempted = true;
      await connection.commit();
      transactionStarted = false;
      return result;
    } catch (error) {
      if (transactionStarted) await connection.rollback();
      if (!commitAttempted && attempt < MAX_DEADLOCK_RETRIES && isDeadlockError(error)) continue;
      throw error;
    } finally {
      connection.release();
    }
  }

  throw new Error("RATE_LIMIT_RETRY_EXHAUSTED");
}

export async function runLoginAttempt<T>(
  limits: readonly LoginRateLimit[],
  authenticate: (connection: PoolConnection) => Promise<T | null>,
  context?: LoginAttemptContext,
): Promise<LoginAttemptResult<T>> {
  validateLimits(limits);
  const fallbackContext: LoginAttemptContext = context ?? {
    emailAttempted: limits[0].key,
  };
  return withRateLimitTransaction(async (connection) => {
    // ล็อกแถวผู้ใช้เพื่อป้องกันการตรวจและบันทึกจำนวนครั้งของบัญชีเดียวกันพร้อมกัน
    if (fallbackContext.userId) {
      await connection.execute(
        "SELECT id FROM users WHERE id=? FOR UPDATE",
        [fallbackContext.userId],
      );
    }
    return runRateLimitedAttemptInTransaction(connection, limits, authenticate, fallbackContext);
  });
}

export async function consumeRateLimitAttempts(
  limits: readonly Pick<LoginRateLimit, "key" | "maxAttempts" | "bucketScope">[],
): Promise<boolean> {
  if (!Array.isArray(limits)) throw new Error("INVALID_RATE_LIMIT");
  const loginLimits: LoginRateLimit[] = limits.map((limit) => ({
    ...limit,
    scope: "email",
  }));
  validateLimits(loginLimits);
  const context = { emailAttempted: "rate-limit-bucket" };

  return withRateLimitTransaction(async (connection) => {
    const orderedLimits = await lockRateLimitBuckets(connection, loginLimits, context);
    for (const limit of orderedLimits) {
      const attempts = await countRecentFailures(
        (query, values) => connection.execute(query, values),
        "email",
        limit.key,
      );
      if (attempts >= limit.maxAttempts) return false;
    }
    for (const { key } of orderedLimits) {
      await insertAttempt(connection, { emailAttempted: key }, false, "rate_limit_request");
    }
    return true;
  });
}

export async function consumeRateLimitAttempt(
  key: string,
  maxAttempts: number,
  bucketScope: RateLimitBucketScope = "email",
): Promise<boolean> {
  return consumeRateLimitAttempts([{ key, maxAttempts, bucketScope }]);
}
