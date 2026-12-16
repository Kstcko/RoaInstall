// ไฟล์นี้ส่งลิงก์ตั้งรหัสผ่านใหม่ไปยังอีเมลของผู้ใช้
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, NextResponse } from "next/server";
import { getDatabase } from "@/lib/db";
import { sendPasswordResetEmail } from "@/lib/email";
import { consumeRateLimitAttempt, getRateLimitKey } from "@/lib/rate-limit";
import { readJsonObject } from "@/lib/request";
import { validateCsrfToken } from "@/lib/csrf";

const GENERIC_RESPONSE = { message: "หากอีเมลนี้มีบัญชีอยู่ ระบบจะส่งลิงก์ตั้งรหัสผ่านให้" };

async function processPasswordReset(email: string, baseUrl: URL): Promise<void> {
  let stage = "find_account";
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

    stage = "create_token";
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

    stage = "send_email";
    try {
      await sendPasswordResetEmail(account.email, account.displayName, resetUrl.toString());
    } catch (error) {
      await db.execute("DELETE FROM user_tokens WHERE token_hash=? AND purpose='password_reset'", [tokenHash]);
      throw error;
    }
  } catch (error) {
    const e = error as { name?: string; code?: string };
    console.error("[PASSWORD_RESET_REQUEST_FAILED]", { stage, name: e?.name ?? "UnknownError", code: e?.code ?? "UNKNOWN" });
  }
}

export async function POST(request: Request) {
  let stage = "parse_request";
  try {
    const body = await readJsonObject(request);
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json({ error: "กรุณากรอกอีเมลให้ถูกต้อง" }, { status: 400 });
    }

    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }
    if (process.env.NODE_ENV === "production" && (!process.env.AUTH_SECRET || process.env.AUTH_SECRET.length < 32)) {
      throw new Error("AUTH_SECRET_NOT_CONFIGURED");
    }

    const base = process.env.APP_BASE_URL;
    const apiKey = process.env.RESEND_API_KEY;
    const from = process.env.RESEND_FROM_EMAIL;
    if (!base || !apiKey || !from) throw new Error("PASSWORD_RESET_EMAIL_NOT_CONFIGURED");
    const baseUrl = new URL(base);
    if (process.env.NODE_ENV === "production" && baseUrl.protocol !== "https:") {
      throw new Error("APP_BASE_URL_MUST_USE_HTTPS");
    }

    stage = "rate_limit";
    const key = getRateLimitKey("password-reset-request", email);
    if (!(await consumeRateLimitAttempt(key, 3))) {
      return NextResponse.json(GENERIC_RESPONSE, { status: 202 });
    }

    stage = "schedule_delivery";
    after(() => processPasswordReset(email, baseUrl));
    return NextResponse.json(GENERIC_RESPONSE, { status: 202 });
  } catch (error) {
    const e = error as { name?: string; code?: string };
    console.error("[PASSWORD_RESET_REQUEST_FAILED]", { stage, name: e?.name ?? "UnknownError", code: e?.code ?? "UNKNOWN" });
    return NextResponse.json({ error: "ไม่สามารถส่งคำขอตั้งรหัสผ่านได้ในขณะนี้" }, { status: 503 });
  }
}
