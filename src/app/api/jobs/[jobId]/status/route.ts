// ไฟล์นี้เอาไว้เปลี่ยนสถานะงานติดตั้ง (รอดำเนินการ / กำลังทำ / เสร็จ)
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getCurrentUser, verifyPassword } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { readJsonObject } from "@/lib/request";
import { writeAuditLog } from "@/lib/audit";
import { validateCsrfToken } from "@/lib/csrf";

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
        l.created_at AS changedAt,FALSE AS reauthenticated,u.display_name AS changedBy
       FROM job_status_logs l JOIN users u ON u.id=l.changed_by
       WHERE l.job_id=? ORDER BY l.created_at DESC,l.id DESC LIMIT 100`,
      [jobId],
    );
    return NextResponse.json({ history });
  } catch (error) {
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์ดูประวัติสถานะ" : "โหลดประวัติสถานะไม่สำเร็จ" }, { status });
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ jobId: string }> }) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    if (user.role === "technician") {
      return NextResponse.json({ error: "Technician ไม่สามารถเปลี่ยนสถานะ SO ได้" }, { status: 403 });
    }
    await requirePermission(user.id, "jobs.change_status");
    const { jobId } = await context.params;
    if (!uuidPattern.test(jobId)) return NextResponse.json({ error: "รหัสงานไม่ถูกต้อง" }, { status: 400 });
    const body = await readJsonObject(request);
    if (!body) return NextResponse.json({ error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
    const next = body.status;
    if (next !== "waiting" && next !== "progress" && next !== "done") return NextResponse.json({ error: "สถานะไม่ถูกต้อง" }, { status: 400 });

    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    let reauthenticated = false;
    if (next === "done") {
      if (typeof body.username !== "string" || body.username.length > 80 || typeof body.password !== "string" || !body.password || body.password.length > 256) return NextResponse.json({ error: "ต้องยืนยัน Username และ Password" }, { status: 400 });
      const [accounts] = await getDatabase().execute("SELECT username,password_hash FROM users WHERE id=? AND is_active=1", [user.id]);
      const account = (accounts as { username: string; password_hash: string }[])[0];
      if (!account || account.username !== body.username || !(await verifyPassword(body.password, account.password_hash))) return NextResponse.json({ error: "ข้อมูลยืนยันตัวตนไม่ถูกต้อง" }, { status: 401 });
      reauthenticated = true;
    }
    const connection = await getDatabase().getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute(
        `SELECT j.status,j.created_by AS createdBy,j.supervisor_id AS supervisorId,j.job_number AS jobNumber
         FROM install_jobs j WHERE j.id=? AND j.deleted_at IS NULL FOR UPDATE`,
        [jobId],
      );
      const current = (rows as { status: string; createdBy: string; supervisorId: string; jobNumber: string }[])[0];
      if (!current) { await connection.rollback(); return NextResponse.json({ error: "ไม่พบงาน" }, { status: 404 }); }
      const [itemRows] = await connection.execute(
        `SELECT i.id,i.status,
          COALESCE(ia.main_assignee_id,i.assigned_user_id) AS mainAssigneeId,
          ia.assistant_assignee_id AS assistantAssigneeId
         FROM install_job_items i LEFT JOIN item_assignments ia ON ia.item_id=i.id
         WHERE i.job_id=? AND i.deleted_at IS NULL
         ORDER BY i.id FOR UPDATE`,
        [jobId],
      );
      const items = itemRows as {
        id: string;
        status: string;
        mainAssigneeId: string | null;
        assistantAssigneeId: string | null;
      }[];
      const assignedToJob = current.supervisorId?.toLowerCase() === user.id.toLowerCase() ||
        items.some((item) => [item.mainAssigneeId, item.assistantAssigneeId]
          .some((assigneeId) => assigneeId?.toLowerCase() === user.id.toLowerCase()));
      if (!["admin", "head_technician", "store", "technician"].includes(user.role) ||
          (user.role === "technician" && !assignedToJob)) {
        await connection.rollback();
        return NextResponse.json({ error: "ไม่มีสิทธิ์เปลี่ยนสถานะงานนี้" }, { status: 403 });
      }
      const allowedTransition = current.status === next || (current.status === "waiting" && next === "progress") || (current.status === "progress" && next === "done");
      if (!allowedTransition) { await connection.rollback(); return NextResponse.json({ error: "ไม่อนุญาตให้ย้อนสถานะงาน" }, { status: 409 }); }
      if (next === "done" &&
          (items.length === 0 || items.some((item) => item.status !== "done"))) {
        await connection.rollback();
        return NextResponse.json({ error: "ต้องทำ S/N ทุกชิ้นให้เสร็จก่อนปิด SO" }, { status: 409 });
      }
      if (current.status !== next) {
        await connection.execute("UPDATE install_jobs SET status=?,updated_by=? WHERE id=?", [next, user.id, jobId]);
        await connection.execute(
          "INSERT INTO job_status_logs (id,job_id,old_status,new_status,changed_by,job_number_snapshot) VALUES (?,?,?,?,?,?)",
          [randomUUID(), jobId, current.status, next, user.id, current.jobNumber],
        );
        const recipients = [...new Set([
          current.createdBy,
          current.supervisorId,
          ...items.flatMap((item) => [item.mainAssigneeId, item.assistantAssigneeId]),
        ].filter((recipient): recipient is string => Boolean(recipient) && recipient !== user.id))];
        for (const recipient of recipients) {
          await connection.execute(
            `INSERT INTO user_notifications
             (id,user_id,notification_type,title,message,reference_type,reference_id)
             VALUES (?,?,'job_status_changed',?,?,?,?)`,
            [randomUUID(), recipient, "สถานะงานมีการเปลี่ยนแปลง", `งาน ${current.jobNumber} เปลี่ยนเป็น ${next}`, "install_job", jobId],
          );
        }
        await writeAuditLog(connection, user.id, "job.status_changed", "install_job", jobId, { oldStatus: current.status, newStatus: next, reauthenticated });
      }
      await connection.commit();
    } catch (error) { await connection.rollback(); throw error; }
    finally { connection.release(); }
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof Error && error.message === "FORBIDDEN") return NextResponse.json({ error: "ไม่มีสิทธิ์ทำรายการ" }, { status: 403 });
    return NextResponse.json({ error: "ไม่สามารถเปลี่ยนสถานะได้ หรือยังไม่ได้เชื่อมต่อ TiDB" }, { status: 503 });
  }
}
