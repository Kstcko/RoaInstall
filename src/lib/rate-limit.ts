// จำกัดการลองเข้าสู่ระบบโดยใช้ตารางประวัติ login_attempts ที่มีอยู่ใน TiDB
// ไม่ลบประวัติเดิม และไม่ต้องสร้างตาราง rate limit เพิ่ม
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
};

export type LoginAttemptContext = {
  emailAttempted: string;
  userId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
};

type AttemptCountRow = { attempts: number };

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

export async function runLoginAttempt<T>(
  limits: readonly LoginRateLimit[],
  authenticate: (connection: PoolConnection) => Promise<T | null>,
  context?: LoginAttemptContext,
): Promise<LoginAttemptResult<T>> {
  if (!limits.length) throw new Error("LOGIN_RATE_LIMITS_REQUIRED");
  const db = getDatabase();
  const fallbackContext: LoginAttemptContext = context ?? {
    emailAttempted: limits[0].key,
  };
  const connection = await db.getConnection();
  let transactionStarted = false;

  try {
    await connection.beginTransaction();
    transactionStarted = true;

    // ล็อกแถวผู้ใช้เพื่อป้องกันการตรวจและบันทึกจำนวนครั้งของบัญชีเดียวกันพร้อมกัน
    if (fallbackContext.userId) {
      await connection.execute(
        "SELECT id FROM users WHERE id=? FOR UPDATE",
        [fallbackContext.userId],
      );
    }

    const lockedKeys: string[] = [];
    for (const limit of [...limits].sort((a, b) => a.key.localeCompare(b.key))) {
      if (!/^[a-f0-9]{64}$/i.test(limit.key) ||
          !Number.isSafeInteger(limit.maxAttempts) || limit.maxAttempts < 1) {
        throw new Error("INVALID_RATE_LIMIT");
      }
      const scope = limit.scope ?? "email";
      const identifier = scope === "ip"
        ? fallbackContext.ipAddress
        : fallbackContext.emailAttempted;
      if (!identifier) continue;
      const attempts = await countRecentFailures(
        (query, values) => connection.execute(query, values),
        scope,
        identifier,
        fallbackContext.userId,
      );
      if (attempts >= limit.maxAttempts) lockedKeys.push(limit.key);
    }

    if (lockedKeys.length) {
      await connection.commit();
      transactionStarted = false;
      return { status: "limited", limitKeys: lockedKeys };
    }

    const value = await authenticate(connection);
    if (value !== null) {
      await insertAttempt(connection, fallbackContext, true, null);
      await connection.commit();
      transactionStarted = false;
      return { status: "success", value };
    }

    await insertAttempt(connection, fallbackContext, false, "invalid_credentials");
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
  if (!/^[a-f0-9]{64}$/i.test(key) || !Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error("INVALID_RATE_LIMIT");
  }
  const db = getDatabase();
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const attempts = await countRecentFailures(
      (query, values) => connection.execute(query, values),
      "email",
      key,
    );
    if (attempts >= maxAttempts) {
      await connection.commit();
      return false;
    }
    await insertAttempt(connection, { emailAttempted: key }, false, "rate_limit_request");
    await connection.commit();
    return true;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export async function isRateLimited(key: string): Promise<boolean> {
  const attempts = await countRecentFailures(
    (query, values) => getDatabase().execute(query, values) as Promise<unknown>,
    "email",
    key,
  );
  return attempts >= 5;
}

export async function recordFailedAttempt(key: string, _maxAttempts = 5): Promise<void> {
  const connection = await getDatabase().getConnection();
  try {
    await insertAttempt(connection, { emailAttempted: key }, false, "profile_password_failed");
  } finally {
    connection.release();
  }
}

export async function clearFailedAttempts(key: string): Promise<void> {
  const connection = await getDatabase().getConnection();
  try {
    // เก็บเหตุการณ์สำเร็จไว้เป็นจุดเริ่มต้นของรอบใหม่ แทนการลบประวัติการเข้าสู่ระบบ
    await insertAttempt(connection, { emailAttempted: key }, true, null);
  } finally {
    connection.release();
  }
}
