import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { readJsonObject } from "@/lib/request";
import { validateCsrfToken } from "@/lib/csrf";
import { writeAuditLog } from "@/lib/audit";

type Context = { params: Promise<{ jobId: string }> };
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(_request: Request, context: Context) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    if (!["admin", "head_technician", "technician", "intern"].includes(user.role)) {
      return NextResponse.json({ error: "Role นี้ไม่มีสิทธิ์รายงาน" }, { status: 403 });
    }
    await requirePermission(user.id, "jobs.view");
    const { jobId: itemId } = await context.params;
    if (!uuidPattern.test(itemId)) return NextResponse.json({ error: "รหัส S/N ไม่ถูกต้อง" }, { status: 400 });

    const [rows] = await getDatabase().execute(
      `SELECT rs.id,rs.item_id AS itemId,rs.form_url AS formUrl,
        rs.response_reference AS responseReference,rs.status,rs.submitted_at AS submittedAt,
        rs.submitted_by AS submittedBy,rs.serial_number_snapshot AS serialNumber,
        i.item_name AS itemName,j.id AS jobId,j.job_number AS jobNumber,j.job_name AS jobName,
        j.supervisor_id AS supervisorId,i.status AS itemStatus,
        COALESCE(ia.main_assignee_id,i.assigned_user_id) AS mainAssigneeId,
        ia.assistant_assignee_id AS assistantAssigneeId
       FROM report_sessions rs
       LEFT JOIN install_job_items i ON i.id=rs.item_id
       LEFT JOIN install_jobs j ON j.id=i.job_id
       LEFT JOIN item_assignments ia ON ia.item_id=i.id
       WHERE rs.item_id=? LIMIT 1`,
      [itemId],
    );
    const report = (rows as Record<string, unknown>[])[0];
    if (!report) return NextResponse.json({ error: "ไม่พบ Report session ของ S/N นี้" }, { status: 404 });
    const allowed = user.role === "intern"
      ? report.itemStatus === "done" &&
        typeof report.assistantAssigneeId === "string" &&
        report.assistantAssigneeId.toLowerCase() === user.id.toLowerCase()
      : ["admin", "head_technician", "technician"].includes(user.role) &&
        report.itemStatus === "done";
    if (!allowed) return NextResponse.json({ error: "ไม่มีสิทธิ์ดู Report session นี้" }, { status: 403 });
    return NextResponse.json({ report: { ...report, submitted: report.status === "submitted" } });
  } catch (error) {
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์ดูรายงานติดตั้ง" : "โหลด Report session ไม่สำเร็จ" }, { status });
  }
}

export async function PATCH(request: Request, context: Context) {
  let connection: Awaited<ReturnType<ReturnType<typeof getDatabase>["getConnection"]>> | undefined;
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    if (!["admin", "head_technician", "technician", "intern"].includes(user.role)) {
      return NextResponse.json({ error: "ไม่มีสิทธิ์ยืนยัน Report นี้" }, { status: 403 });
    }
    await requirePermission(user.id, user.role === "admin" ? "users.manage" : "jobs.view");
    const { jobId: itemId } = await context.params;
    if (!uuidPattern.test(itemId)) return NextResponse.json({ error: "รหัส S/N ไม่ถูกต้อง" }, { status: 400 });
    const body = await readJsonObject(request);
    const responseReference = typeof body?.responseReference === "string" ? body.responseReference.trim() : "";
    if (!responseReference || responseReference.length > 255) {
      return NextResponse.json({ error: "กรุณาระบุ Reference ของคำตอบ Microsoft Forms" }, { status: 400 });
    }
    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    connection = await getDatabase().getConnection();
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      `SELECT rs.id,rs.status,i.status AS itemStatus,ia.assistant_assignee_id AS assistantAssigneeId
       FROM report_sessions rs
       JOIN install_job_items i ON i.id=rs.item_id
       LEFT JOIN item_assignments ia ON ia.item_id=i.id
       WHERE rs.item_id=? FOR UPDATE`,
      [itemId],
    );
    const session = (rows as {
      id: string;
      status: string;
      itemStatus: string;
      assistantAssigneeId: string | null;
    }[])[0];
    if (!session) {
      await connection.rollback();
      return NextResponse.json({ error: "ไม่พบ Report session" }, { status: 404 });
    }
    if (session.itemStatus !== "done") {
      await connection.rollback();
      return NextResponse.json({ error: "ยืนยัน Report ได้เฉพาะ S/N ที่สถานะเสร็จแล้ว" }, { status: 409 });
    }
    if (user.role === "intern" && (
      session.assistantAssigneeId?.toLowerCase() !== user.id.toLowerCase()
    )) {
      await connection.rollback();
      return NextResponse.json({ error: "Intern ยืนยัน Report ได้เฉพาะ S/N ที่มอบหมายเป็น Assistant" }, { status: 403 });
    }
    if (session.status === "submitted") {
      await connection.rollback();
      return NextResponse.json({ error: "Report session นี้ยืนยันแล้ว" }, { status: 409 });
    }
    await connection.execute(
      `UPDATE report_sessions
       SET response_reference=?,status='submitted',submitted_by=?,submitted_at=UTC_TIMESTAMP(3)
       WHERE id=? AND status='pending'`,
      [responseReference, user.id, session.id],
    );
    await writeAuditLog(connection, user.id, "install_report.confirmed", "report_session", session.id, {
      itemId,
    });
    await connection.commit();
    return NextResponse.json({ ok: true, submitted: true });
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch { /* The connection may already be closed. */ }
    }
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์ยืนยันรายงานติดตั้ง" : "ยืนยัน Report session ไม่สำเร็จ" }, { status });
  } finally {
    connection?.release();
  }
}
