// ไฟล์นี้ส่งอีเมลตั้งรหัสผ่านใหม่ให้พนักงานรายคน (ผู้ดูแลกดส่งให้ได้)
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { sendPasswordResetEmail } from "@/lib/email";
import { requirePermission } from "@/lib/permissions";
import { consumeRateLimitAttempt, getRateLimitKey } from "@/lib/rate-limit";
import { writeAuditLog } from "@/lib/audit";
import { validateCsrfToken } from "@/lib/csrf";

type Context = { params: Promise<{ userId: string }> };
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request: Request, context: Context) {
  let connection: Awaited<ReturnType<ReturnType<typeof getDatabase>["getConnection"]>> | undefined;
  try {
    const actor = await getCurrentUser();
    if (!actor) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    if (actor.role !== "admin") return NextResponse.json({ error: "เฉพาะผู้ดูแลระบบเท่านั้นที่จัดการบัญชีได้" }, { status: 403 });
    await requirePermission(actor.id, "users.manage");
    const { userId } = await context.params;
    if (!uuidPattern.test(userId) || userId === actor.id) return NextResponse.json({ error: "บัญชีเป้าหมายไม่ถูกต้อง" }, { status: 400 });
    const base = process.env.APP_BASE_URL;
    if (!base) return NextResponse.json({ error: "ระบบส่งอีเมลยังตั้งค่าไม่ครบ" }, { status: 503 });
    const baseUrl = new URL(base);
    if (process.env.NODE_ENV === "production" && baseUrl.protocol !== "https:") return NextResponse.json({ error: "ระบบส่งอีเมลยังตั้งค่าไม่ครบ" }, { status: 503 });
    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    const rateKey = getRateLimitKey("staff-password-reset", `${actor.id}:${userId}`);
    if (!(await consumeRateLimitAttempt(rateKey, 5, "account"))) {
      return NextResponse.json({ error: "ส่งคำขอถี่เกินไป กรุณารอสักครู่" }, { status: 429, headers: { "Retry-After": "900" } });
    }

    const [rows] = await getDatabase().execute(
      `SELECT email,display_name AS displayName FROM users
       WHERE id=? AND is_active=1 AND suspended_at IS NULL AND deleted_at IS NULL`,
      [userId],
    );
    const target = (rows as { email: string; displayName: string }[])[0];
    if (!target) return NextResponse.json({ error: "ไม่พบบัญชีที่ใช้งาน" }, { status: 404 });
    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    connection = await getDatabase().getConnection();
    try {
      await connection.beginTransaction();
      await connection.execute(
        "DELETE FROM user_tokens WHERE user_id=? AND purpose='password_reset' AND used_at IS NULL",
        [userId],
      );
      await connection.execute(
        `INSERT INTO user_tokens (id,token_hash,user_id,purpose,expires_at)
         VALUES (?,?,?,'password_reset',DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 30 MINUTE))`,
        [randomUUID(), tokenHash, userId],
      );
      await writeAuditLog(connection, actor.id, "user.password_reset_requested", "user", userId);
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
      connection = undefined;
    }

    const resetUrl = new URL("/reset-password", baseUrl);
    resetUrl.searchParams.set("token", token);
    try {
      await sendPasswordResetEmail(target.email, target.displayName, resetUrl.toString());
    } catch {
      await getDatabase().execute("DELETE FROM user_tokens WHERE token_hash=? AND purpose='password_reset'", [tokenHash]);
      return NextResponse.json({ error: "ส่งอีเมลตั้งรหัสผ่านไม่สำเร็จ" }, { status: 503 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์จัดการบัญชี" : "ไม่สามารถส่งลิงก์ตั้งรหัสผ่านได้" }, { status });
  } finally {
    connection?.release();
  }
}
