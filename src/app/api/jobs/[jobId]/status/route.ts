// ไฟล์นี้เอาไว้เปลี่ยนสถานะงานติดตั้ง (รอดำเนินการ / กำลังทำ / เสร็จ)
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(_request: Request, context: { params: Promise<{ jobId: string }> }) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    await requirePermission(user.id, "jobs.view");
    const { jobId } = await context.params;
    if (!uuidPattern.test(jobId)) return NextResponse.json({ error: "รหัสงานไม่ถูกต้อง" }, { status: 400 });

    const db = getDatabase();
    const [jobs] = await db.execute(
      `SELECT j.id FROM install_jobs j
       WHERE j.id=? AND j.deleted_at IS NULL LIMIT 1`,
      [jobId],
    );
    if (!(jobs as { id: string }[]).length) return NextResponse.json({ error: "ไม่พบงาน" }, { status: 404 });
    const [history] = await db.execute(
      `SELECT l.id,l.old_status AS oldStatus,l.new_status AS newStatus,
        l.created_at AS changedAt,u.display_name AS changedBy
       FROM job_status_logs l JOIN users u ON u.id=l.changed_by
       WHERE l.job_id=? ORDER BY l.created_at DESC,l.id DESC`,
      [jobId],
    );
    return NextResponse.json({ history });
  } catch (error) {
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์ดูประวัติสถานะ" : "โหลดประวัติสถานะไม่สำเร็จ" }, { status });
  }
}

export async function PATCH() {
  return NextResponse.json(
    { error: "สถานะ SO คำนวณอัตโนมัติจากสถานะ S/N และไม่สามารถเปลี่ยนโดยตรงได้" },
    { status: 405 },
  );
}
