// ไฟล์นี้รับรหัสผ่านใหม่จากลิงก์ในอีเมล แล้วบันทึกลงให้ผู้ใช้
import { createHash } from "node:crypto";
import type { PoolConnection } from "mysql2/promise";
import { NextResponse } from "next/server";
import { getDatabase } from "@/lib/db";
import { hashPassword } from "@/lib/auth";
import { readJsonObject } from "@/lib/request";
import { writeAuditLog } from "@/lib/audit";
import { validateCsrfToken } from "@/lib/csrf";

export async function POST(request: Request) {
  const body = await readJsonObject(request);
  const token = typeof body?.token === "string" ? body.token : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
    return NextResponse.json({ error: "ลิงก์ตั้งรหัสผ่านไม่ถูกต้องหรือหมดอายุ" }, { status: 400 });
  }
  if (password.length < 12 || password.length > 256) {
    return NextResponse.json({ error: "รหัสผ่านต้องมีความยาว 12–256 ตัวอักษร" }, { status: 400 });
  }

  const tokenHash = createHash("sha256").update(token).digest("hex");
  if (!(await validateCsrfToken(request))) {
    return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
  }
  let connection: PoolConnection | undefined;
  try {
    connection = await getDatabase().getConnection();
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      `SELECT t.user_id AS userId FROM user_tokens t
       JOIN users u ON u.id=t.user_id AND u.is_active=1 AND u.suspended_at IS NULL AND u.deleted_at IS NULL
       JOIN roles r ON r.id=u.role_id AND r.code<>'intern'
       WHERE t.token_hash=? AND t.used_at IS NULL AND t.expires_at>UTC_TIMESTAMP(3)
         AND t.purpose='password_reset'
       FOR UPDATE`,
      [tokenHash],
    );
    const record = (rows as { userId: string }[])[0];
    if (!record) {
      await connection.rollback();
      return NextResponse.json({ error: "ลิงก์ตั้งรหัสผ่านไม่ถูกต้องหรือหมดอายุ" }, { status: 400 });
    }

    const passwordHash = await hashPassword(password);
    await connection.execute("UPDATE users SET password_hash=? WHERE id=?", [passwordHash, record.userId]);
    await connection.execute("UPDATE user_tokens SET used_at=UTC_TIMESTAMP(3) WHERE token_hash=?", [tokenHash]);
    await connection.execute(
      "UPDATE auth_sessions SET revoked_at=UTC_TIMESTAMP(3) WHERE user_id=? AND revoked_at IS NULL",
      [record.userId],
    );
    await connection.execute(
      "DELETE FROM user_tokens WHERE user_id=? AND purpose='password_reset' AND token_hash<>?",
      [record.userId, tokenHash],
    );
    await writeAuditLog(connection, record.userId, "user.password_reset_completed", "user", record.userId);
    await connection.commit();
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch { /* The connection may already be closed. */ }
    }
    console.error("[PASSWORD_RESET_CONFIRM_FAILED]", {
      name: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json({ error: "ไม่สามารถตั้งรหัสผ่านได้ในขณะนี้" }, { status: 503 });
  } finally {
    connection?.release();
  }
}
