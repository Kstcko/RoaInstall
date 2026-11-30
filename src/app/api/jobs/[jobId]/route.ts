// ไฟล์นี้ดึงและแก้ไขข้อมูลงานติดตั้งรายชิ้น (ดู แก้ หรือลบเข้าถังขยะ)
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { canAssignSupervisor, requirePermission } from "@/lib/permissions";
import { isIsoDate, readJsonObject } from "@/lib/request";
import { writeAuditLog } from "@/lib/audit";
import { validateCsrfToken } from "@/lib/csrf";

type Context = { params: Promise<{ jobId: string }> };
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function fail(error: unknown) {
  const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
  return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์ทำรายการนี้" : "ไม่สามารถอ่านหรือบันทึกข้อมูลงานได้" }, { status });
}

export async function GET(_request: Request, context: Context) {
  try {
    const actor = await getCurrentUser();
    if (!actor) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    await requirePermission(actor.id, "jobs.view");
    const { jobId } = await context.params;
    if (!uuidPattern.test(jobId)) return NextResponse.json({ error: "รหัสงานไม่ถูกต้อง" }, { status: 400 });
    const [rows] = await getDatabase().execute(
      `SELECT j.id,j.job_number AS jobNumber,j.job_name AS jobName,
        j.supervisor_user_id AS supervisorId,j.assistant_user_id AS assistantId,
        s.display_name AS supervisor,a.display_name AS assistant,
        j.job_created_date AS createdDate,j.delivery_date AS deliveryDate,j.status,
        j.created_at AS createdAt,j.updated_at AS updatedAt
       FROM install_jobs j LEFT JOIN users s ON s.id=j.supervisor_user_id
       LEFT JOIN users a ON a.id=j.assistant_user_id
       WHERE j.id=? AND j.deleted_at IS NULL LIMIT 1`,
      [jobId],
    );
    const job = (rows as Record<string, unknown>[])[0];
    if (!job) return NextResponse.json({ error: "ไม่พบงาน" }, { status: 404 });
    return NextResponse.json({ job });
  } catch (error) {
    return fail(error);
  }
}

export async function PATCH(request: Request, context: Context) {
  try {
    const actor = await getCurrentUser();
    if (!actor) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    const { jobId } = await context.params;
    if (!uuidPattern.test(jobId)) return NextResponse.json({ error: "รหัสงานไม่ถูกต้อง" }, { status: 400 });
    const body = await readJsonObject(request);
    const allowedFields = new Set(["jobNumber", "jobName", "supervisorId", "assistantId", "createdDate", "deliveryDate"]);
    const entries = body ? Object.entries(body) : [];
    if (!body || !entries.length || entries.some(([key]) => !allowedFields.has(key))) {
      return NextResponse.json({ error: "ข้อมูลที่ต้องการแก้ไขไม่ถูกต้อง" }, { status: 400 });
    }

    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    const assigning = "supervisorId" in body || "assistantId" in body;
    const editing = entries.some(([key]) => ["jobNumber", "jobName", "createdDate", "deliveryDate"].includes(key));
    if (!assigning && !editing) return NextResponse.json({ error: "ไม่มีข้อมูลที่ต้องการแก้ไข" }, { status: 400 });
    if (editing) await requirePermission(actor.id, "jobs.update");

    const db = getDatabase();
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute(
        `SELECT job_number AS jobNumber,job_name AS jobName,supervisor_user_id AS supervisorId,
          assistant_user_id AS assistantId,job_created_date AS createdDate,delivery_date AS deliveryDate
         FROM install_jobs WHERE id=? AND deleted_at IS NULL FOR UPDATE`,
        [jobId],
      );
      const current = (rows as { jobNumber: string; jobName: string | null; supervisorId: string | null; assistantId: string | null; createdDate: string; deliveryDate: string }[])[0];
      if (!current) {
        await connection.rollback();
        return NextResponse.json({ error: "ไม่พบงาน" }, { status: 404 });
      }

      const jobNumber = body.jobNumber === undefined ? current.jobNumber : typeof body.jobNumber === "string" ? body.jobNumber.trim() : "";
      const jobName = body.jobName === undefined ? current.jobName : body.jobName === null ? null : typeof body.jobName === "string" ? body.jobName.trim() || null : "";
      // supervisorId ว่าง/null = ยังไม่มอบหมายหัวหน้าช่าง
      const supervisorId = body.supervisorId === undefined
        ? current.supervisorId
        : (body.supervisorId === null || body.supervisorId === "") ? null
        : typeof body.supervisorId === "string" ? body.supervisorId : "";
      const assistantId = body.assistantId === undefined ? current.assistantId : body.assistantId === null || body.assistantId === "" ? null : typeof body.assistantId === "string" ? body.assistantId : "";
      const createdDate = body.createdDate === undefined ? String(current.createdDate).slice(0, 10) : typeof body.createdDate === "string" ? body.createdDate : "";
      const deliveryDate = body.deliveryDate === undefined ? String(current.deliveryDate).slice(0, 10) : typeof body.deliveryDate === "string" ? body.deliveryDate : "";
      if (!jobNumber || jobNumber.length > 100 || (jobName !== null && (typeof jobName !== "string" || jobName.length > 255)) || (supervisorId !== null && !uuidPattern.test(supervisorId)) || (assistantId !== null && !uuidPattern.test(assistantId)) || !isIsoDate(createdDate) || !isIsoDate(deliveryDate) || deliveryDate < createdDate) {
        await connection.rollback();
        return NextResponse.json({ error: "กรุณาตรวจสอบเลขที่งาน ผู้รับผิดชอบ และวันที่" }, { status: 400 });
      }

      // ตรวจสิทธิ์มอบหมายเฉพาะเมื่อมีการเปลี่ยนแปลงจริง
      // ถ้าไม่มีการเปลี่ยน (ส่งค่าเดิมมา) ผู้ไม่มีสิทธิ์มอบหมายยังแก้ไขงานได้ตามปกติ
      const supervisorChanged = supervisorId !== current.supervisorId;
      const assistantChanged = (assistantId || null) !== (current.assistantId || null);
      // เปลี่ยนหัวหน้าช่าง: ต้อง�เป็น Head Technician เท่านั้น
      if (supervisorChanged && !canAssignSupervisor(actor.role)) {
        await connection.rollback();
        return NextResponse.json({ error: "เฉพาะหัวหน้าช่างเท่านั้นที่มอบหมายหัวหน้าช่างได้" }, { status: 403 });
      }
      // เปลี่ยนผู้ช่วย: ใช้สิทธิ์ jobs.assign_supervisor ตามนโยบายเดิม
      if (assistantChanged) {
        await requirePermission(actor.id, "jobs.assign_supervisor");
      }

      if (supervisorChanged || assistantChanged) {
        const [people] = await connection.execute(
          `SELECT u.id,r.code AS role FROM users u JOIN roles r ON r.id=u.role_id
           WHERE u.is_active=1 AND r.is_active=1 AND (u.id=? OR u.id=?)`,
          [supervisorId || "00000000-0000-4000-8000-000000000000", assistantId || "00000000-0000-4000-8000-000000000000"],
        );
        const activePeople = people as { id: string; role: string }[];
        const supervisorOk = supervisorId === null || activePeople.some((person) => person.id === supervisorId && person.role === "head_technician");
        const assistantOk = !assistantId || activePeople.some((person) => person.id === assistantId && person.role !== "head_technician");
        if (!supervisorOk || !assistantOk) {
          await connection.rollback();
          return NextResponse.json({ error: "หัวหน้าช่างหรือผู้ช่วยติดตั้งไม่ถูกต้อง" }, { status: 400 });
        }
      }

      await connection.execute(
        `UPDATE install_jobs SET job_number=?,job_name=?,supervisor_user_id=?,assistant_user_id=?,
          job_created_date=?,delivery_date=?,updated_by_user_id=? WHERE id=?`,
        [jobNumber, jobName, supervisorId, assistantId, createdDate, deliveryDate, actor.id, jobId],
      );
      await writeAuditLog(connection, actor.id, "job.updated", "install_job", jobId, { changedFields: entries.map(([key]) => key).join(",") });
      await connection.commit();
      return NextResponse.json({ ok: true });
    } catch (error) {
      await connection.rollback();
      if (error && typeof error === "object" && "code" in error && error.code === "ER_DUP_ENTRY") {
        return NextResponse.json({ error: "เลขที่งานนี้มีอยู่แล้ว" }, { status: 409 });
      }
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    return fail(error);
  }
}
