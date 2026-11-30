// ไฟล์นี้บันทึกผลการตรวจงานติดตั้ง พร้อมรูปถ่ายประกอบ
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { writeAuditLog } from "@/lib/audit";
import { requirePermission } from "@/lib/permissions";
import { readJsonObject } from "@/lib/request";
import { validateCsrfToken } from "@/lib/csrf";

const PHOTO_LIMIT = 600_000;
const TOTAL_PHOTO_LIMIT = 3_000_000;
const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validatePhotos(value: unknown): { mime: string; data: string }[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 5) return null;
  let totalBytes = 0;
  const photos: { mime: string; data: string }[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(item);
    if (!match) return null;
    const mime = match[1] === "jpeg" ? "image/jpeg" : `image/${match[1]}`;
    const data = match[2];
    const bytes = Buffer.from(data, "base64");
    if (!bytes.length || bytes.length > PHOTO_LIMIT || bytes.toString("base64") !== data) return null;
    const isJpeg = mime === "image/jpeg" && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const isPng = mime === "image/png" && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const isWebp = mime === "image/webp" && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP";
    if (!isJpeg && !isPng && !isWebp) return null;
    totalBytes += bytes.length;
    if (totalBytes > TOTAL_PHOTO_LIMIT) return null;
    photos.push({ mime, data });
  }
  return photos;
}

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    await requirePermission(user.id, "jobs.view");
    const db = getDatabase();
    const assignedCondition = user.role === "admin" ? "" : "AND (j.supervisor_user_id=? OR j.assistant_user_id=?)";
    const values = user.role === "admin" ? [] : [user.id, user.id];
    const [eligibleRows] = await db.execute(
      `SELECT j.id,j.job_number AS jobNumber,j.job_name AS jobName,
        s.display_name AS supervisor,a.display_name AS assistant,
        GROUP_CONCAT(DISTINCT NULLIF(i.serial_number,'') ORDER BY i.serial_number SEPARATOR ', ') AS serialNumbers,
        GROUP_CONCAT(DISTINCT NULLIF(i.department,'') ORDER BY i.department SEPARATOR ', ') AS departments
       FROM install_jobs j JOIN users s ON s.id=j.supervisor_user_id
       LEFT JOIN users a ON a.id=j.assistant_user_id
       LEFT JOIN install_job_items i ON i.job_id=j.id
       LEFT JOIN install_reports r ON r.job_id=j.id
       WHERE j.status='done' AND j.deleted_at IS NULL AND r.id IS NULL ${assignedCondition}
       GROUP BY j.id ORDER BY j.updated_at DESC LIMIT 100`,
      values,
    );
    const reportCondition = user.role === "admin" ? "" : "WHERE checker_user_id=?";
    const [reportRows] = await db.execute(
      `SELECT id,job_id AS jobId,job_number AS jobNumber,checker_name AS checkerName,
        computer_type AS computerType,brand,created_at AS createdAt
       FROM install_reports ${reportCondition} ORDER BY created_at DESC LIMIT 100`,
      user.role === "admin" ? [] : [user.id],
    );
    return NextResponse.json({ eligibleJobs: eligibleRows, reports: reportRows });
  } catch (error) {
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์ดูรายงานติดตั้ง" : "โหลดรายงานติดตั้งไม่สำเร็จ" }, { status });
  }
}

export async function POST(request: Request) {
  let connection: Awaited<ReturnType<ReturnType<typeof getDatabase>["getConnection"]>> | undefined;
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    await requirePermission(user.id, "jobs.view");
    const body = await readJsonObject(request);
    const jobId = typeof body?.jobId === "string" ? body.jobId : "";
    const computerType = typeof body?.computerType === "string" ? body.computerType.trim() : "";
    const brand = typeof body?.brand === "string" ? body.brand.trim() : "";
    if (!JOB_ID.test(jobId) || !computerType || computerType.length > 120 || !brand || brand.length > 120) {
      return NextResponse.json({ error: "กรุณาเลือกงานและกรอกรูปแบบคอมพิวเตอร์กับยี่ห้อ" }, { status: 400 });
    }
    if (body?.specificationsChecked !== true || body?.neatnessChecked !== true || body?.warrantySealApplied !== true) {
      return NextResponse.json({ error: "กรุณายืนยันรายการตรวจสอบทุกข้อก่อนบันทึก" }, { status: 400 });
    }
    const photos = validatePhotos(body.photos);
    if (!photos) return NextResponse.json({ error: "แนบรูป JPG, PNG หรือ WEBP 1–5 รูป รวมไม่เกิน 3 MB" }, { status: 400 });

    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    connection = await getDatabase().getConnection();
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      `SELECT j.job_number AS jobNumber,j.status,j.deleted_at AS deletedAt,
        j.supervisor_user_id AS supervisorId,j.assistant_user_id AS assistantId,
        s.display_name AS checkerName
       FROM install_jobs j JOIN users s ON s.id=j.supervisor_user_id
       WHERE j.id=? FOR UPDATE`,
      [jobId],
    );
    const job = (rows as { jobNumber: string; status: string; deletedAt: string | null; supervisorId: string; assistantId: string | null; checkerName: string }[])[0];
    if (!job || job.deletedAt || job.status !== "done") {
      await connection.rollback();
      return NextResponse.json({ error: "ไม่พบงานที่เสร็จสิ้นและยังอยู่ในระบบ" }, { status: 404 });
    }
    if (user.role !== "admin" && user.id !== job.supervisorId && user.id !== job.assistantId) {
      await connection.rollback();
      return NextResponse.json({ error: "รายงานได้เฉพาะงานที่มอบหมายให้บัญชีของคุณ" }, { status: 403 });
    }
    const reportId = randomUUID();
    await connection.execute(
      `INSERT INTO install_reports (id,job_id,job_number,checker_name,checker_user_id,
        specifications_checked,neatness_checked,warranty_seal_applied,computer_type,brand,photos_json)
       VALUES (?,?,?,?,?,TRUE,TRUE,TRUE,?,?,?)`,
      [reportId, jobId, job.jobNumber, job.checkerName, user.id, computerType, brand, JSON.stringify(photos)],
    );
    await writeAuditLog(connection, user.id, "install_report.created", "install_report", reportId, { jobId, photoCount: photos.length });
    await connection.commit();
    return NextResponse.json({ ok: true, jobNumber: job.jobNumber }, { status: 201 });
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch { /* Connection may be closed. */ }
    }
    if (error && typeof error === "object" && "code" in error && error.code === "ER_DUP_ENTRY") {
      return NextResponse.json({ error: "งานนี้มี Report แล้ว ไม่สามารถส่งซ้ำได้" }, { status: 409 });
    }
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์ส่งรายงานติดตั้ง" : "บันทึกรายงานติดตั้งไม่สำเร็จ" }, { status });
  } finally {
    connection?.release();
  }
}
