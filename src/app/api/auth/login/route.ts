// ไฟล์นี้จัดการหน้าล็อกอิน เช็กชื่อผู้ใช้กับรหัสผ่าน
// ถ้าถูกต้องก็สร้าง session ให้ และมีการจำกัดจำนวนครั้งที่ลองผิด
import { NextResponse } from "next/server";
import { createSession, verifyPassword } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { clearFailedAttempts, getRateLimitKey, isRateLimited, recordFailedAttempt } from "@/lib/rate-limit";
import { readJsonObject } from "@/lib/request";
import { setCsrfCookie, validateCsrfToken, generateCsrfToken } from "@/lib/csrf";

const MAX_LOGIN_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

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
    const db = getDatabase();
    const key = getRateLimitKey(request, "login", identifier);
    if (await isRateLimited(key)) {
      return NextResponse.json(
        { error: "ลองเข้าสู่ระบบหลายครั้งเกินไป กรุณารอ 15 นาที" },
        { status: 429, headers: { "Retry-After": String(LOCK_MINUTES * 60) } },
      );
    }

    const [rows] = await db.execute(
      `SELECT u.id,u.password_hash FROM users u JOIN roles r ON r.id=u.role_id
       WHERE (u.username=? OR u.email=?) AND u.is_active=1 AND r.is_active=1 LIMIT 1`,
      [identifier, identifier],
    );
    const user = (rows as { id: string; password_hash: string }[])[0];
    stage = "password_verification";
    if (!user || !(await verifyPassword(password, user.password_hash))) {
      await recordFailedAttempt(key, MAX_LOGIN_ATTEMPTS);
      return NextResponse.json({ error: "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง" }, { status: 401 });
    }

    await clearFailedAttempts(key);
    stage = "update_last_login";
    await db.execute("UPDATE users SET last_login_at=UTC_TIMESTAMP(3) WHERE id=?", [user.id]);
    stage = "create_session";
    await createSession(user.id);
    await setCsrfCookie(generateCsrfToken());
    return NextResponse.json({ ok: true });
  } catch (error: unknown) {
    const e = error as { name?: string; code?: string; errno?: number; sqlState?: string };
    console.error("[LOGIN_API_ERROR]", {
      stage,
      name: e?.name ?? "UnknownError",
      code: e?.code ?? "UNKNOWN",
      errno: e?.errno ?? null,
      sqlState: e?.sqlState ?? null,
    });

    if (error instanceof Error && ["DATABASE_NOT_CONFIGURED", "AUTH_SECRET_NOT_CONFIGURED"].includes(error.message)) {
      return NextResponse.json({ error: "การตั้งค่าระบบยังไม่ครบ" }, { status: 503 });
    }
    return NextResponse.json({ error: "ระบบยืนยันตัวตนยังไม่พร้อมใช้งาน" }, { status: 503 });
  }
}
