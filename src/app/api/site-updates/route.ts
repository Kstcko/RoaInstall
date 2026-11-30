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
    const [rows] = await getDatabase().execute(
      `SELECT u.id,u.title,u.body,u.category,u.created_at AS createdAt,a.display_name AS author
       FROM site_updates u JOIN users a ON a.id=u.published_by_user_id
       WHERE u.is_published=1 ORDER BY u.created_at DESC LIMIT 20`,
    );
    return NextResponse.json({ updates: rows });
  } catch (error) {
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์ดูประกาศ" : "โหลดประกาศไม่สำเร็จ" }, { status });
  }
}

export async function POST(request: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    await requirePermission(user.id, "users.manage");
    const body = await readJsonObject(request);
    if (!body) return NextResponse.json({ error: "ข้อมูลประกาศไม่ถูกต้อง" }, { status: 400 });

    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    const title = typeof body.title === "string" ? body.title.trim() : "";
    const text = typeof body.body === "string" ? body.body.trim() : "";
    const category = typeof body.category === "string" ? body.category.trim() : "general";
    if (!title || title.length > 180 || !text || text.length > 5000 || !/^[a-z0-9_-]{1,40}$/i.test(category)) {
      return NextResponse.json({ error: "กรุณาตรวจชื่อ ประเภท และเนื้อหาประกาศ" }, { status: 400 });
    }
    const connection = await getDatabase().getConnection();
    const updateId = randomUUID();
    try {
      await connection.beginTransaction();
      await connection.execute(
        "INSERT INTO site_updates (id,title,body,category,is_published,published_by_user_id) VALUES (?,?,?,?,TRUE,?)",
        [updateId, title, text, category, user.id],
      );
      await connection.execute(
        `INSERT INTO user_notifications (id,user_id,title,body,href)
         SELECT UUID(),u.id,?,?,? FROM users u JOIN roles r ON r.id=u.role_id WHERE u.is_active=1 AND r.is_active=1`,
        ["ประกาศใหม่จากผู้ดูแลระบบ", title, "/#site-updates"],
      );
      await writeAuditLog(connection, user.id, "site_update.published", "site_update", updateId, { category });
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
