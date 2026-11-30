import { NextResponse } from "next/server";
import { destroySession, getCurrentUser, hashPassword, verifyPassword } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { readJsonObject } from "@/lib/request";
import { writeAuditLog } from "@/lib/audit";
import { validateCsrfToken } from "@/lib/csrf";

export async function PATCH(request: Request) {
  try {
    const actor = await getCurrentUser();
    if (!actor) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    const body = await readJsonObject(request);
    if (!body) return NextResponse.json({ error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });

    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    const displayName = typeof body.displayName === "string" ? body.displayName.trim() : "";
    const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
    const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
    const passwordChange = currentPassword.length > 0 || newPassword.length > 0;
    if (!displayName || displayName.length > 160 || (passwordChange && (!currentPassword || newPassword.length < 12 || newPassword.length > 256))) {
      return NextResponse.json({ error: "กรุณาตรวจสอบชื่อที่แสดงและรหัสผ่าน (รหัสผ่านใหม่อย่างน้อย 12 ตัวอักษร)" }, { status: 400 });
    }

    const db = getDatabase();
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute("SELECT password_hash AS passwordHash FROM users WHERE id=? AND is_active=1 FOR UPDATE", [actor.id]);
      const account = (rows as { passwordHash: string }[])[0];
      if (!account) {
        await connection.rollback();
        return NextResponse.json({ error: "ไม่พบบัญชีที่ใช้งาน" }, { status: 404 });
      }
      if (passwordChange && !(await verifyPassword(currentPassword, account.passwordHash))) {
        await connection.rollback();
        return NextResponse.json({ error: "รหัสผ่านปัจจุบันไม่ถูกต้อง" }, { status: 401 });
      }
      if (passwordChange) {
        const passwordHash = await hashPassword(newPassword);
        await connection.execute("UPDATE users SET display_name=?,password_hash=? WHERE id=?", [displayName, passwordHash, actor.id]);
        await connection.execute("UPDATE auth_sessions SET revoked_at=UTC_TIMESTAMP(3) WHERE user_id=? AND revoked_at IS NULL", [actor.id]);
      } else {
        await connection.execute("UPDATE users SET display_name=? WHERE id=?", [displayName, actor.id]);
      }
      await writeAuditLog(connection, actor.id, passwordChange ? "profile.password_changed" : "profile.updated", "user", actor.id, { passwordChanged: passwordChange });
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }

    if (passwordChange) await destroySession();
    return NextResponse.json({ ok: true, passwordChanged: passwordChange });
  } catch {
    return NextResponse.json({ error: "ไม่สามารถบันทึกข้อมูลโปรไฟล์ได้" }, { status: 503 });
  }
}
