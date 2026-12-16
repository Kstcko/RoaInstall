import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { writeAuditLog } from "@/lib/audit";
import { requirePermission } from "@/lib/permissions";
import { readJsonObject } from "@/lib/request";
import { validateCsrfToken } from "@/lib/csrf";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const formsHosts = new Set(["forms.office.com", "forms.microsoft.com"]);

function isMicrosoftFormsUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && formsHosts.has(url.hostname.toLowerCase()) &&
      !url.username && !url.password && value.length <= 1000;
  } catch {
    return false;
  }
}

function apiFailure(error: unknown) {
  const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
  return NextResponse.json(
    { error: status === 403 ? "ไม่มีสิทธิ์จัดการรายงานติดตั้ง" : "ไม่สามารถจัดการรายงานติดตั้งได้" },
    { status },
  );
}

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    await requirePermission(user.id, "jobs.view");

    const db = getDatabase();
    const scope = user.role === "admin"
      ? ""
      : `AND (j.supervisor_id=? OR COALESCE(ia.main_assignee_id,i.assigned_user_id)=?
          OR ia.assistant_assignee_id=? OR rs.submitted_by=?)`;
    const scopeValues = user.role === "admin" ? [] : [user.id, user.id, user.id, user.id];
    const [eligibleRows] = await db.execute(
      `SELECT i.id AS itemId,j.id AS jobId,j.job_number AS jobNumber,j.job_name AS jobName,
        i.serial_number AS serialNumber,i.item_name AS itemName,j.supervisor_id AS supervisorId,
        supervisor.display_name AS supervisor,rs.id AS reportSessionId,rs.form_url AS formUrl,
        rs.status AS reportStatus
       FROM install_job_items i JOIN install_jobs j ON j.id=i.job_id
       LEFT JOIN item_assignments ia ON ia.item_id=i.id
       LEFT JOIN users supervisor ON supervisor.id=j.supervisor_id
       LEFT JOIN report_sessions rs ON rs.item_id=i.id
       WHERE i.deleted_at IS NULL AND j.deleted_at IS NULL
         AND i.status='done' AND j.status='done'
         AND (rs.id IS NULL OR rs.status='pending') ${scope}
       ORDER BY j.updated_at DESC,i.serial_number ASC LIMIT 200`,
      scopeValues,
    );
    const [reportRows] = await db.execute(
      `SELECT rs.id,rs.item_id AS itemId,rs.form_url AS formUrl,
        rs.response_reference AS responseReference,rs.status,rs.submitted_at AS submittedAt,
        rs.submitted_by AS submittedBy,rs.serial_number_snapshot AS serialNumber,
        j.id AS jobId,j.job_number AS jobNumber,j.job_name AS jobName
       FROM report_sessions rs
       LEFT JOIN install_job_items i ON i.id=rs.item_id
       LEFT JOIN install_jobs j ON j.id=i.job_id
       LEFT JOIN item_assignments ia ON ia.item_id=i.id
       WHERE (j.deleted_at IS NULL OR j.id IS NULL) ${scope}
       ORDER BY rs.updated_at DESC LIMIT 100`,
      scopeValues,
    );
    return NextResponse.json({ eligibleItems: eligibleRows, reports: reportRows });
  } catch (error) {
    return apiFailure(error);
  }
}

export async function POST(request: Request) {
  let connection: Awaited<ReturnType<ReturnType<typeof getDatabase>["getConnection"]>> | undefined;
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    if (user.role === "intern") {
      return NextResponse.json({ error: "Intern ดูรายงานได้อย่างเดียว" }, { status: 403 });
    }
    await requirePermission(user.id, "jobs.view");

    const body = await readJsonObject(request);
    const itemId = typeof body?.itemId === "string" ? body.itemId : "";
    const formUrl = typeof body?.formUrl === "string" ? body.formUrl.trim() : "";
    if (!UUID.test(itemId) || !isMicrosoftFormsUrl(formUrl)) {
      return NextResponse.json({ error: "เลือกรายการ S/N และ URL ของ Microsoft Forms ที่ถูกต้อง" }, { status: 400 });
    }
    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    connection = await getDatabase().getConnection();
    await connection.beginTransaction();
    const [items] = await connection.execute(
      `SELECT i.serial_number AS serialNumber,i.item_name AS itemName,j.job_number AS jobNumber,
        j.supervisor_id AS supervisorId,
        i.status AS itemStatus,j.status AS jobStatus,j.deleted_at AS jobDeletedAt,
        COALESCE(ia.main_assignee_id,i.assigned_user_id) AS mainAssigneeId,
        ia.assistant_assignee_id AS assistantAssigneeId
       FROM install_job_items i JOIN install_jobs j ON j.id=i.job_id
       LEFT JOIN item_assignments ia ON ia.item_id=i.id
       WHERE i.id=? AND i.deleted_at IS NULL FOR UPDATE`,
      [itemId],
    );
    const item = (items as {
      serialNumber: string;
      itemName: string;
      jobNumber: string;
      supervisorId: string | null;
      itemStatus: string;
      jobStatus: string;
      jobDeletedAt: string | null;
      mainAssigneeId: string | null;
      assistantAssigneeId: string | null;
    }[])[0];
    if (!item || item.jobDeletedAt || item.itemStatus !== "done" || item.jobStatus !== "done") {
      await connection.rollback();
      return NextResponse.json({ error: "ไม่พบ S/N ที่ติดตั้งเสร็จและยังอยู่ในระบบ" }, { status: 404 });
    }
    const assigned = [item.mainAssigneeId, item.assistantAssigneeId]
      .some((assigneeId) => assigneeId?.toLowerCase() === user.id.toLowerCase());
    const isSupervisor = user.role === "head_technician" &&
      item.supervisorId?.toLowerCase() === user.id.toLowerCase();
    if (user.role !== "admin" && !assigned && !isSupervisor) {
      await connection.rollback();
      return NextResponse.json({ error: "รายงานได้เฉพาะ S/N ที่มอบหมายให้บัญชีของคุณ" }, { status: 403 });
    }

    const [existingRows] = await connection.execute(
      "SELECT id,status FROM report_sessions WHERE item_id=? FOR UPDATE",
      [itemId],
    );
    const existing = (existingRows as { id: string; status: string }[])[0];
    if (existing?.status === "submitted") {
      await connection.rollback();
      return NextResponse.json({ error: "S/N นี้มี Report ที่ยืนยันแล้ว" }, { status: 409 });
    }

    let reportSessionId = existing?.id;
    if (existing) {
      await connection.execute("UPDATE report_sessions SET form_url=? WHERE id=?", [formUrl, existing.id]);
    } else {
      reportSessionId = randomUUID();
      await connection.execute(
        `INSERT INTO report_sessions (id,item_id,form_url,status,serial_number_snapshot)
         VALUES (?,?,?,'pending',?)`,
        [reportSessionId, itemId, formUrl, item.serialNumber],
      );
    }
    await writeAuditLog(connection, user.id, "install_report.form_opened", "report_session", reportSessionId!, {
      itemId,
      jobNumber: item.jobNumber,
    });
    await connection.commit();
    return NextResponse.json({
      reportSessionId,
      itemId,
      jobNumber: item.jobNumber,
      serialNumber: item.serialNumber,
      formUrl,
      status: "pending",
      submitted: false,
    }, { status: existing ? 200 : 201 });
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch { /* The connection may already be closed. */ }
    }
    if (error && typeof error === "object" && "code" in error && error.code === "ER_DUP_ENTRY") {
      return NextResponse.json({ error: "Report session นี้มีอยู่แล้ว" }, { status: 409 });
    }
    return apiFailure(error);
  } finally {
    connection?.release();
  }
}
