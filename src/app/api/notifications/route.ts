// ไฟล์นี้จัดการการแจ้งเตือนของผู้ใช้ เช่น ดึงรายการและนับจำนวนที่ยังไม่อ่าน
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { readJsonObject } from "@/lib/request";
import { validateCsrfToken } from "@/lib/csrf";

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    const [rows] = await getDatabase().execute(
      `SELECT id,title,message,reference_type AS referenceType,reference_id AS referenceId,
        is_read AS isRead,created_at AS createdAt,read_at AS readAt
       FROM user_notifications
       WHERE user_id=?
       ORDER BY created_at DESC LIMIT 50`,
      [user.id],
    );
    const [counts] = await getDatabase().execute(
      "SELECT COUNT(*) AS unread FROM user_notifications WHERE user_id=? AND is_read=0",
      [user.id],
    );
    return NextResponse.json({ notifications: rows, unread: Number((counts as { unread: number }[])[0]?.unread || 0) });
  } catch {
    return NextResponse.json({ error: "โหลดการแจ้งเตือนไม่สำเร็จ" }, { status: 503 });
  }
}

export async function PATCH(request: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    if (user.role === "intern") {
      return NextResponse.json({ error: "Intern ไม่สามารถแก้ไขข้อมูลได้" }, { status: 403 });
    }
    const body = await readJsonObject(request);
    const id = typeof body?.id === "string" ? body.id : "";
    if (!body || (body.all !== true && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))) {
      return NextResponse.json({ error: "ข้อมูลการแจ้งเตือนไม่ถูกต้อง" }, { status: 400 });
    }

    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    if (body.all === true) {
      await getDatabase().execute(
        "UPDATE user_notifications SET is_read=1,read_at=UTC_TIMESTAMP(3) WHERE user_id=? AND is_read=0",
        [user.id],
      );
    } else {
      await getDatabase().execute(
        "UPDATE user_notifications SET is_read=1,read_at=UTC_TIMESTAMP(3) WHERE id=? AND user_id=? AND is_read=0",
        [id, user.id],
      );
    }
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "อัปเดตการแจ้งเตือนไม่สำเร็จ" }, { status: 503 });
  }
}
