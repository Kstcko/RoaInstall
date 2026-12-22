// ไฟล์นี้ส่งลิงก์ตั้งรหัสผ่านใหม่ไปยังอีเมลของผู้ใช้
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, NextResponse } from "next/server";
import { getDatabase } from "@/lib/db";
import { sendPasswordResetEmail } from "@/lib/email";
import {
  consumeRateLimitAttempts,
  getRateLimitKey,
  getTrustedVercelClientIp,
} from "@/lib/rate-limit";
import { readJsonObject } from "@/lib/request";
import { validateCsrfToken } from "@/lib/csrf";

const GENERIC_RESPONSE = { message: "หากอีเมลนี้มีบัญชีอยู่ ระบบจะส่งลิงก์ตั้งรหัสผ่านให้" };

type PasswordResetStage =
  | "parse_json"
  | "csrf_validation"
  | "environment_config"
  | "trusted_ip"
  | "rate_limit"
  | "schedule_delivery"
  | "database_lookup"
  | "token_creation"
  | "email_provider"
  | "token_cleanup";

const STAGE_ERROR_CODES: Record<PasswordResetStage, string> = {
  parse_json: "INVALID_JSON",
  csrf_validation: "CSRF_VALIDATION_FAILED",
  environment_config: "PASSWORD_RESET_CONFIG_INVALID",
  trusted_ip: "TRUSTED_IP_UNAVAILABLE",
  rate_limit: "RATE_LIMIT_OPERATION_FAILED",
  schedule_delivery: "DELIVERY_SCHEDULE_FAILED",
  database_lookup: "DATABASE_LOOKUP_FAILED",
  token_creation: "RESET_TOKEN_CREATION_FAILED",
  email_provider: "EMAIL_PROVIDER_FAILED",
  token_cleanup: "RESET_TOKEN_CLEANUP_FAILED",
};
const SAFE_ERROR_CODES = new Set([
  "AUTH_SECRET_NOT_CONFIGURED",
  "PASSWORD_RESET_EMAIL_NOT_CONFIGURED",
  "APP_BASE_URL_INVALID",
  "APP_BASE_URL_MUST_USE_HTTPS",
  "ER_DUP_ENTRY",
  "ER_LOCK_DEADLOCK",
  "ER_LOCK_WAIT_TIMEOUT",
  "ER_NO_SUCH_TABLE",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EAI_AGAIN",
]);

function logPasswordResetFailure(stage: PasswordResetStage, error: unknown): void {
  const errorObject = error && typeof error === "object" ? error as { name?: unknown; code?: unknown } : null;
  const rawName = errorObject?.name;
  const name = typeof rawName === "string" && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(rawName)
    ? rawName
    : "UnknownError";
  const rawCode = errorObject?.code;
  const code = typeof rawCode === "string" && SAFE_ERROR_CODES.has(rawCode)
    ? rawCode
    : STAGE_ERROR_CODES[stage];
  console.error("[PASSWORD_RESET_REQUEST_FAILED]", { stage, name, code });
}

function codedError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

async function processPasswordReset(email: string, baseUrl: URL): Promise<void> {
  let stage: PasswordResetStage = "database_lookup";
  try {
    const db = getDatabase();
    if (Math.random() < 0.01) {
      await db.execute(
        "DELETE FROM user_tokens WHERE purpose='password_reset' AND (expires_at<UTC_TIMESTAMP(3) OR used_at IS NOT NULL)",
      );
    }
    const [rows] = await db.execute(
      `SELECT u.id,u.email,u.display_name AS displayName FROM users u
       JOIN roles r ON r.id=u.role_id AND r.code<>'intern'
       WHERE u.email=? AND u.is_active=1 AND u.suspended_at IS NULL AND u.deleted_at IS NULL LIMIT 1`,
      [email],
    );
    const account = (rows as { id: string; email: string; displayName: string }[])[0];
    if (!account) return;

    stage = "token_creation";
    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [activeRows] = await connection.execute(
        `SELECT u.id FROM users u
         JOIN roles r ON r.id=u.role_id AND r.code<>'intern'
         WHERE u.id=? AND u.is_active=1 AND u.suspended_at IS NULL AND u.deleted_at IS NULL FOR UPDATE`,
        [account.id],
      );
      if (!(activeRows as { id: string }[]).length) {
        await connection.rollback();
        return;
      }
      // Keep earlier unexpired links valid so a later request cannot invalidate an email already sent.
      await connection.execute(
        `INSERT INTO user_tokens (id,token_hash,user_id,purpose,expires_at)
         VALUES (?,?,?,'password_reset',DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 30 MINUTE))`,
        [randomUUID(), tokenHash, account.id],
      );
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    const resetUrl = new URL("/reset-password", baseUrl);
    resetUrl.searchParams.set("token", token);

    stage = "email_provider";
    try {
      await sendPasswordResetEmail(account.email, account.displayName, resetUrl.toString());
    } catch (error) {
      stage = "token_cleanup";
      await db.execute("DELETE FROM user_tokens WHERE token_hash=? AND purpose='password_reset'", [tokenHash]);
      stage = "email_provider";
      throw error;
    }
  } catch (error) {
    logPasswordResetFailure(stage, error);
  }
}

export async function POST(request: Request) {
  let stage: PasswordResetStage = "parse_json";
  try {
    const body = await readJsonObject(request);
    if (!body) {
      logPasswordResetFailure(stage, new SyntaxError());
      return NextResponse.json({ error: "กรุณากรอกอีเมลให้ถูกต้อง" }, { status: 400 });
    }
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json({ error: "กรุณากรอกอีเมลให้ถูกต้อง" }, { status: 400 });
    }

    stage = "csrf_validation";
    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }
    stage = "environment_config";
    if (process.env.NODE_ENV === "production" && (!process.env.AUTH_SECRET || process.env.AUTH_SECRET.length < 32)) {
      throw codedError("AUTH_SECRET_NOT_CONFIGURED");
    }

    const base = process.env.APP_BASE_URL;
    const apiKey = process.env.RESEND_API_KEY;
    const from = process.env.RESEND_FROM_EMAIL;
    if (!base || !apiKey || !from) throw codedError("PASSWORD_RESET_EMAIL_NOT_CONFIGURED");
    let baseUrl: URL;
    try {
      baseUrl = new URL(base);
    } catch {
      throw codedError("APP_BASE_URL_INVALID");
    }
    if (process.env.NODE_ENV === "production" && baseUrl.protocol !== "https:") {
      throw codedError("APP_BASE_URL_MUST_USE_HTTPS");
    }

    stage = "trusted_ip";
    const clientIp = getTrustedVercelClientIp(request);
    const vercelProduction = process.env.VERCEL === "1" && process.env.NODE_ENV === "production";
    if (vercelProduction && !clientIp) {
      return NextResponse.json({ error: "ระบบส่งคำขอตั้งรหัสผ่านยังไม่พร้อมใช้งาน" }, { status: 503 });
    }

    stage = "rate_limit";
    const limits = [
      {
        key: getRateLimitKey("password-reset-request", email),
        maxAttempts: 3,
        bucketScope: "email" as const,
      },
      {
        key: getRateLimitKey("password-reset-request-global", "global"),
        maxAttempts: 500,
        bucketScope: "global" as const,
      },
      ...(clientIp
        ? [{
          key: getRateLimitKey("password-reset-request-ip", clientIp),
          maxAttempts: 10,
          bucketScope: "ip" as const,
        }]
        : []),
    ];
    if (!(await consumeRateLimitAttempts(limits))) {
      return NextResponse.json(GENERIC_RESPONSE, { status: 202 });
    }

    stage = "schedule_delivery";
    after(() => processPasswordReset(email, baseUrl));
    return NextResponse.json(GENERIC_RESPONSE, { status: 202 });
  } catch (error) {
    logPasswordResetFailure(stage, error);
    return NextResponse.json({ error: "ไม่สามารถส่งคำขอตั้งรหัสผ่านได้ในขณะนี้" }, { status: 503 });
  }
}
