// ไฟล์นี้ทำเครื่องหมายประกาศรายฉบับว่าอ่านแล้ว
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { validateCsrfToken } from "@/lib/csrf";
import { writeAuditLog } from "@/lib/audit";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(_request: Request, context: RouteContext) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    await requirePermission(user.id, "dashboard.view");

    const { id } = await context.params;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      return NextResponse.json({ error: "รหัสประกาศไม่ถูกต้อง" }, { status: 400 });
    }

    if (!(await validateCsrfToken(_request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    const db = getDatabase();
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      await connection.execute(
        `INSERT IGNORE INTO user_notifications (id, user_id, title, body, href, read_at)
         SELECT UUID(), ?, title, body, href, UTC_TIMESTAMP(3)
         FROM site_updates WHERE id = ?`,
        [user.id, id],
      );
      await writeAuditLog(connection, user.id, "site_update.read", "site_update", id, {});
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
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์" : "ทำเครื่องหมายอ่านไม่สำเร็จ" }, { status });
  }
}