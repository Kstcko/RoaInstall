import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getCurrentUser, verifyPassword } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { readJsonObject } from "@/lib/request";
import { writeAuditLog } from "@/lib/audit";
import { validateCsrfToken } from "@/lib/csrf";

type Context = { params: Promise<{ jobId: string; itemId: string }> };
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const statuses = new Set(["waiting", "progress", "done"]);

export async function PATCH(request: Request, context: Context) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    if (!["head_technician", "technician"].includes(user.role)) {
      return NextResponse.json({ error: "เฉพาะ Head Technician และ Technician เท่านั้นที่เปลี่ยนสถานะ S/N ได้" }, { status: 403 });
    }
    await requirePermission(user.id, "jobs.change_status");

    const { jobId, itemId } = await context.params;
    if (!uuidPattern.test(jobId) || !uuidPattern.test(itemId)) {
      return NextResponse.json({ error: "รหัสงานหรือรายการไม่ถูกต้อง" }, { status: 400 });
    }

    const body = await readJsonObject(request);
    if (!body || typeof body.status !== "string" || !statuses.has(body.status)) {
      return NextResponse.json({ error: "สถานะไม่ถูกต้อง" }, { status: 400 });
    }
    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    let reauthenticated = false;
    if (body.status === "done") {
      if (typeof body.username !== "string" || body.username.length > 80 ||
          typeof body.password !== "string" || !body.password || body.password.length > 256) {
        return NextResponse.json({ error: "ต้องยืนยัน Username และ Password" }, { status: 400 });
      }
      const [accounts] = await getDatabase().execute(
        "SELECT username,password_hash FROM users WHERE id=? AND is_active=1 AND suspended_at IS NULL AND deleted_at IS NULL",
        [user.id],
      );
      const account = (accounts as { username: string; password_hash: string }[])[0];
      if (!account || account.username !== body.username || !(await verifyPassword(body.password, account.password_hash))) {
        return NextResponse.json({ error: "ข้อมูลยืนยันตัวตนไม่ถูกต้อง" }, { status: 401 });
      }
      reauthenticated = true;
    }

    const connection = await getDatabase().getConnection();
    try {
      await connection.beginTransaction();
      const [jobRows] = await connection.execute(
        "SELECT id FROM install_jobs WHERE id=? AND deleted_at IS NULL FOR UPDATE",
        [jobId],
      );
      if (!(jobRows as { id: string }[]).length) {
        await connection.rollback();
        return NextResponse.json({ error: "ไม่พบงาน" }, { status: 404 });
      }
      const [rows] = await connection.execute(
        `SELECT i.status,i.serial_number AS serialNumber,i.item_name AS itemName,
          COALESCE(ia.main_assignee_id,i.assigned_user_id) AS mainAssigneeId,
          ia.assistant_assignee_id AS assistantAssigneeId
         FROM install_job_items i
         LEFT JOIN item_assignments ia ON ia.item_id=i.id
         WHERE i.id=? AND i.job_id=? AND i.deleted_at IS NULL FOR UPDATE`,
        [itemId, jobId],
      );
      const item = (rows as {
        status: string;
        serialNumber: string;
        itemName: string;
        mainAssigneeId: string | null;
        assistantAssigneeId: string | null;
      }[])[0];
      if (!item) {
        await connection.rollback();
        return NextResponse.json({ error: "ไม่พบรายการอุปกรณ์" }, { status: 404 });
      }

      const assigned = [item.mainAssigneeId, item.assistantAssigneeId]
        .some((assigneeId) => assigneeId?.toLowerCase() === user.id.toLowerCase());
      if (user.role === "technician" && !assigned) {
        await connection.rollback();
        return NextResponse.json({ error: "ไม่มีสิทธิ์เปลี่ยนสถานะรายการนี้" }, { status: 403 });
      }

      const nextStatus = body.status;
      const allowedTransition = item.status === nextStatus ||
        (item.status === "waiting" && nextStatus === "progress") ||
        (item.status === "progress" && nextStatus === "done");
      if (!allowedTransition) {
        await connection.rollback();
        return NextResponse.json({ error: "ไม่อนุญาตให้ย้อนสถานะรายการ" }, { status: 409 });
      }

      if (item.status !== nextStatus) {
        await connection.execute(
          "UPDATE install_job_items SET status=?,updated_by=? WHERE id=?",
          [nextStatus, user.id, itemId],
        );
        await connection.execute(
          `INSERT INTO item_progress_logs
           (id,item_id,serial_number_snapshot,task_name_snapshot,action,old_data,new_data,changed_by)
           VALUES (?,?,?,?, 'status_changed',?,?,?)`,
          [
            randomUUID(),
            itemId,
            item.serialNumber,
            item.itemName,
            JSON.stringify({ status: item.status }),
            JSON.stringify({ status: nextStatus, reauthenticated }),
            user.id,
          ],
        );
        await writeAuditLog(connection, user.id, "job.item_status_changed", "install_job_item", itemId, {
          oldStatus: item.status,
          newStatus: nextStatus,
          reauthenticated,
        });
      }

      await connection.commit();
      return NextResponse.json({ ok: true, status: nextStatus });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json(
      { error: status === 403 ? "ไม่มีสิทธิ์เปลี่ยนสถานะรายการ" : "ไม่สามารถเปลี่ยนสถานะรายการได้" },
      { status },
    );
  }
}
