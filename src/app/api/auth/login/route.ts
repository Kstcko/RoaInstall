// ไฟล์นี้จัดการหน้าล็อกอิน เช็กชื่อผู้ใช้กับรหัสผ่าน
// ถ้าถูกต้องก็สร้าง session ให้ และมีการจำกัดจำนวนครั้งที่ลองผิด
import { NextResponse } from "next/server";
import { createSession, verifyPassword } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { getDatabaseErrorCode } from "@/lib/database-config.mjs";
import { getRateLimitKey, getTrustedVercelClientIp, runLoginAttempt } from "@/lib/rate-limit";
import { readJsonObject } from "@/lib/request";
import { setCsrfCookie, validateCsrfToken, generateCsrfToken } from "@/lib/csrf";

const MAX_LOGIN_ATTEMPTS = 5;
const MAX_IP_LOGIN_ATTEMPTS = 20;
const LOCK_MINUTES = 15;
const DUMMY_PASSWORD_HASH = `scrypt$${"0".repeat(32)}$${"0".repeat(128)}`;

export async function POST(request: Request) {
  let stage = "parse_request";
  try {
    const body = await readJsonObject(request);
    if (!body) return NextResponse.json({ error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });

    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    // รับได้ทั้ง username และ email เพราะหน้าเว็บส่ง email มาให้
    // ถ้า username ว่างหรือไม่มี ให้ใช้ email แทน
    const username = typeof body.username === "string" ? body.username.trim() : "";
    const email = typeof body.email === "string" ? body.email.trim() : "";
    const identifier = username || email;
    const password = typeof body.password === "string" ? body.password : "";
    if (!identifier || identifier.length > 254 || !password || password.length > 256) {
      return NextResponse.json({ error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
    }

    stage = "database_lookup";
    if (process.env.NODE_ENV === "production" && (!process.env.AUTH_SECRET || process.env.AUTH_SECRET.length < 32)) {
      throw new Error("AUTH_SECRET_NOT_CONFIGURED");
    }
    const vercelProduction = process.env.VERCEL === "1" && process.env.NODE_ENV === "production";
    const clientIp = getTrustedVercelClientIp(request);
    if (vercelProduction && !clientIp) {
      return NextResponse.json({ error: "ระบบยืนยันตัวตนยังไม่พร้อมใช้งาน" }, { status: 503 });
    }

    const [identityRows] = await getDatabase().execute(
      "SELECT id FROM users WHERE (username=? OR email=?) AND is_active=1 AND suspended_at IS NULL AND deleted_at IS NULL LIMIT 1",
      [identifier, identifier],
    );
    const candidate = (identityRows as { id: string }[])[0];
    // Unknown identifiers must not create one persistent limiter row per guess.
    const accountKey = candidate
      ? getRateLimitKey("login", candidate.id)
      : clientIp
        ? null
        : getRateLimitKey("login-unknown", identifier);
    const limits = [
      ...(accountKey ? [{
        key: accountKey,
        maxAttempts: MAX_LOGIN_ATTEMPTS,
        clearOnSuccess: true,
        scope: "email" as const,
        bucketScope: candidate ? "account" as const : "email" as const,
      }] : []),
      ...(clientIp
        ? [{
          key: getRateLimitKey("login-ip", clientIp),
          maxAttempts: MAX_IP_LOGIN_ATTEMPTS,
          scope: "ip" as const,
          bucketScope: "ip" as const,
        }]
        : []),
    ];
    stage = "password_verification";
    const result = await runLoginAttempt(limits, async (connection) => {
      const [rows] = await connection.execute(
        `SELECT u.id,u.password_hash FROM users u JOIN roles r ON r.id=u.role_id
         WHERE (u.username=? OR u.email=?) AND u.is_active=1
           AND u.suspended_at IS NULL AND u.deleted_at IS NULL AND r.is_active=1 LIMIT 1`,
        [identifier, identifier],
      );
      const user = (rows as { id: string; password_hash: string }[])[0];
      const passwordMatches = await verifyPassword(password, user?.password_hash ?? DUMMY_PASSWORD_HASH);
      return user && passwordMatches ? user : null;
    }, {
      emailAttempted: identifier,
      userId: candidate?.id ?? null,
      ipAddress: clientIp,
      userAgent: request.headers.get("user-agent"),
    });
    if (result.status === "limited") {
      if (accountKey && result.limitKeys.includes(accountKey)) {
        return NextResponse.json({ error: "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง" }, { status: 401 });
      }
      return NextResponse.json(
        { error: "ลองเข้าสู่ระบบหลายครั้งเกินไป กรุณารอ 15 นาที" },
        { status: 429, headers: { "Retry-After": String(LOCK_MINUTES * 60) } },
      );
    }
    if (result.status === "invalid") {
      return NextResponse.json({ error: "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง" }, { status: 401 });
    }

    const user = result.value;
    const db = getDatabase();
    stage = "update_last_login";
    await db.execute("UPDATE users SET last_login_at=UTC_TIMESTAMP(3) WHERE id=?", [user.id]);
    stage = "create_session";
    await createSession(user.id, body.remember === true);
    await setCsrfCookie(generateCsrfToken());
    return NextResponse.json({ ok: true });
  } catch (error: unknown) {
    console.error("[LOGIN_API_ERROR]", {
      stage,
      code: error instanceof Error && error.message === "AUTH_SECRET_NOT_CONFIGURED"
        ? "AUTH_SECRET_NOT_CONFIGURED"
        : getDatabaseErrorCode(error),
    });

    if (error instanceof Error && [
      "DATABASE_NOT_CONFIGURED",
      "DATABASE_CONFIG_INVALID",
      "DATABASE_POOL_INITIALIZATION_FAILED",
      "AUTH_SECRET_NOT_CONFIGURED",
    ].includes(error.message)) {
      return NextResponse.json({ error: "การตั้งค่าระบบยังไม่ครบ" }, { status: 503 });
    }
    return NextResponse.json({ error: "ระบบยืนยันตัวตนยังไม่พร้อมใช้งาน" }, { status: 503 });
  }
}
