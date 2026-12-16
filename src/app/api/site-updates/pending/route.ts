// ไฟล์นี้ดึงประกาศที่ยังไม่เผยแพร่ สำหรับให้ผู้ดูแลตรวจสอบ
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    if (user.role !== "admin") return NextResponse.json({ error: "เฉพาะผู้ดูแลระบบเท่านั้นที่ดูประกาศร่างได้" }, { status: 403 });
    await requirePermission(user.id, "users.manage");

    const db = getDatabase();
    const [rows] = await db.execute(
      `SELECT id,title,content,update_type AS updateType,created_at AS createdAt
       FROM site_updates
       WHERE is_published=0 AND deleted_at IS NULL
       ORDER BY created_at DESC`,
    );

    return NextResponse.json({ updates: rows });
  } catch (error) {
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์ดูประกาศ" : "โหลดประกาศไม่สำเร็จ" }, { status });
  }
}