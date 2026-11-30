// ไฟล์นี้ทำเครื่องหมายว่าอ่านประกาศทั้งหมดแล้ว
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { validateCsrfToken } from "@/lib/csrf";
import { writeAuditLog } from "@/lib/audit";

export async function POST(request: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    await requirePermission(user.id, "dashboard.view");

    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    const db = getDatabase();
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      await connection.execute(
        `INSERT IGNORE INTO user_notifications (id, user_id, title, body, href, read_at)
         SELECT UUID(), ?, title, body, href, UTC_TIMESTAMP(3)
         FROM site_updates WHERE is_published = 1`,
        [user.id],
      );
      await writeAuditLog(connection, user.id, "site_update.read_all", "site_update", null, {});
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์" : "ทำเครื่องหมายอ่านทั้งหมดไม่สำเร็จ" }, { status });
  }
}