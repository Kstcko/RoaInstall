// ไฟล์นี้ดึงผลการตรวจงานติดตั้งของงานเดียวส่งกลับไปให้หน้าเว็บ
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";

type Context = { params: Promise<{ jobId: string }> };
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(_request: Request, context: Context) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    await requirePermission(user.id, "jobs.view");
    const { jobId } = await context.params;
    if (!uuidPattern.test(jobId)) return NextResponse.json({ error: "รหัสงานไม่ถูกต้อง" }, { status: 400 });
    const [rows] = await getDatabase().execute(
      `SELECT r.id,r.job_id AS jobId,r.job_number AS jobNumber,r.checker_name AS checkerName,
        r.specifications_checked AS specificationsChecked,r.neatness_checked AS neatnessChecked,
        r.warranty_seal_applied AS warrantySealApplied,r.computer_type AS computerType,r.brand,
        r.photos_json AS photos,r.created_at AS createdAt,
        r.checker_user_id AS checkerUserId,j.supervisor_user_id AS supervisorId,j.assistant_user_id AS assistantId
       FROM install_reports r JOIN install_jobs j ON j.id=r.job_id WHERE r.job_id=? LIMIT 1`,
      [jobId],
    );
    const report = (rows as Record<string, unknown>[])[0];
    if (!report) return NextResponse.json({ error: "ไม่พบรายงานติดตั้ง" }, { status: 404 });
    if (user.role !== "admin" && report.checkerUserId !== user.id && report.supervisorId !== user.id && report.assistantId !== user.id) {
      return NextResponse.json({ error: "ไม่มีสิทธิ์ดูรูปและรายละเอียด Report นี้" }, { status: 403 });
    }
    let parsedPhotos: { mime: string; data: string }[];
    try {
      parsedPhotos = typeof report.photos === "string" ? JSON.parse(report.photos) as { mime: string; data: string }[] : report.photos as { mime: string; data: string }[];
    } catch {
      return NextResponse.json({ error: "ข้อมูลรูปภาพในรายงานไม่ถูกต้อง" }, { status: 503 });
    }
    return NextResponse.json({ report: { ...report, photos: parsedPhotos.map((photo) => `data:${photo.mime};base64,${photo.data}`) } });
  } catch (error) {
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์ดูรายงานติดตั้ง" : "โหลดรายงานติดตั้งไม่สำเร็จ" }, { status });
  }
}
