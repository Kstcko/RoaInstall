// ไฟล์นี้จัดการประกาศจากผู้ดูแลระบบ เช่น ดึงรายการและเผยแพร่ประกาศใหม่
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { readJsonObject } from "@/lib/request";
import { writeAuditLog } from "@/lib/audit";
import { validateCsrfToken } from "@/lib/csrf";

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ updates: [] });
    await requirePermission(user.id, "dashboard.view");
    const db = getDatabase();
    const [rows] = await db.execute(
      `SELECT u.id,u.title,u.content,u.update_type AS updateType,
        u.created_at AS createdAt,a.display_name AS author,(r.update_id IS NOT NULL) AS isRead
       FROM site_updates u JOIN users a ON a.id=u.created_by
       LEFT JOIN site_update_reads r ON r.update_id=u.id AND r.user_id=?
       WHERE u.is_published=1 AND u.deleted_at IS NULL
       ORDER BY u.created_at DESC LIMIT 20`,
      [user.id],
    );
    const [counts] = await db.execute(
      `SELECT COUNT(*) AS unread FROM site_updates u
       LEFT JOIN site_update_reads r ON r.update_id=u.id AND r.user_id=?
       WHERE u.is_published=1 AND u.deleted_at IS NULL AND r.update_id IS NULL`,
      [user.id],
    );
    return NextResponse.json({
      updates: rows,
      unreadCount: Number((counts as { unread: number }[])[0]?.unread || 0),
    });
  } catch (error) {
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์ดูประกาศ" : "โหลดประกาศไม่สำเร็จ" }, { status });
  }
}

export async function POST(request: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    if (user.role !== "admin") return NextResponse.json({ error: "เฉพาะผู้ดูแลระบบเท่านั้นที่เผยแพร่ประกาศได้" }, { status: 403 });
    await requirePermission(user.id, "users.manage");
    const body = await readJsonObject(request);
    if (!body) return NextResponse.json({ error: "ข้อมูลประกาศไม่ถูกต้อง" }, { status: 400 });

    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    const title = typeof body.title === "string" ? body.title.trim() : "";
    const content = typeof body.content === "string" ? body.content.trim() : "";
    const updateType = typeof body.updateType === "string" ? body.updateType : "announcement";
    const updateTypes = new Set(["feature", "improvement", "maintenance", "announcement"]);
    if (!title || title.length > 255 || !content || content.length > 5000 || !updateTypes.has(updateType)) {
      return NextResponse.json({ error: "กรุณาตรวจชื่อ ประเภท และเนื้อหาประกาศ" }, { status: 400 });
    }
    const connection = await getDatabase().getConnection();
    const updateId = randomUUID();
    try {
      await connection.beginTransaction();
      await connection.execute(
        "INSERT INTO site_updates (id,title,content,update_type,is_published,published_at,created_by,updated_by) VALUES (?,?,?,?,TRUE,UTC_TIMESTAMP(3),?,?)",
        [updateId, title, content, updateType, user.id, user.id],
      );
      await writeAuditLog(connection, user.id, "site_update.published", "site_update", updateId, { updateType });
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (error) {
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์เผยแพร่ประกาศ" : "เผยแพร่ประกาศไม่สำเร็จ" }, { status });
  }
}
