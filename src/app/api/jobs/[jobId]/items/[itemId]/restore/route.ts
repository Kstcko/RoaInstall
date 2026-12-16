import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { writeAuditLog } from "@/lib/audit";
import { validateCsrfToken } from "@/lib/csrf";

type RouteContext = { params: Promise<{ jobId: string; itemId: string }> };
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function PATCH(request: Request, context: RouteContext) {
  let connection: Awaited<ReturnType<ReturnType<typeof getDatabase>["getConnection"]>> | undefined;
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    await requirePermission(user.id, "trash.restore");
    const { jobId, itemId } = await context.params;
    if (!uuidPattern.test(jobId) || !uuidPattern.test(itemId)) {
      return NextResponse.json({ error: "รหัสรายการไม่ถูกต้อง" }, { status: 400 });
    }
    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    connection = await getDatabase().getConnection();
    await connection.beginTransaction();
    const [jobRows] = await connection.execute(
      "SELECT id,status,deleted_at AS deletedAt FROM install_jobs WHERE id=? FOR UPDATE",
      [jobId],
    );
    const job = (jobRows as { id: string; status: string; deletedAt: Date | string | null }[])[0];
    if (!job) {
      await connection.rollback();
      return NextResponse.json({ error: "ไม่พบงาน" }, { status: 404 });
    }
    if (job.deletedAt !== null) {
      await connection.rollback();
      return NextResponse.json({ error: "กรุณากู้คืน SO ก่อนกู้คืนรายการอุปกรณ์" }, { status: 409 });
    }

    const [itemRows] = await connection.execute(
      `SELECT id,item_name AS itemName,serial_number AS serialNumber,status,
        deleted_at AS deletedAt,deleted_by AS deletedBy,deletion_source AS deletionSource,
        deletion_batch_id AS deletionBatchId
       FROM install_job_items
       WHERE id=? AND job_id=? AND deleted_at IS NOT NULL FOR UPDATE`,
      [itemId, jobId],
    );
    const item = (itemRows as {
      id: string;
      itemName: string;
      serialNumber: string;
      status: string;
      deletedAt: Date | string;
      deletedBy: string | null;
      deletionSource: string | null;
      deletionBatchId: string | null;
    }[])[0];
    if (!item) {
      await connection.rollback();
      return NextResponse.json({ error: "ไม่พบรายการอุปกรณ์ในถังขยะ" }, { status: 404 });
    }
    if (item.deletionSource !== "item" || !item.deletionBatchId) {
      await connection.rollback();
      return NextResponse.json({ error: "รายการนี้ต้องกู้คืนพร้อม SO หรือไม่มีข้อมูลชุดการลบ" }, { status: 409 });
    }
    if (job.status === "done" && item.status !== "done") {
      await connection.rollback();
      return NextResponse.json({ error: "SO ที่เสร็จแล้วกู้คืนได้เฉพาะ S/N ที่เสร็จแล้ว" }, { status: 409 });
    }

    const [duplicates] = await connection.execute(
      "SELECT id FROM install_job_items WHERE serial_number=? AND id<>? LIMIT 1 FOR UPDATE",
      [item.serialNumber, item.id],
    );
    if ((duplicates as { id: string }[]).length) {
      await connection.rollback();
      return NextResponse.json({ error: "Serial Number นี้ถูกใช้งานแล้ว จึงกู้คืนรายการไม่ได้" }, { status: 409 });
    }

    const [stateRows] = await connection.execute(
      `SELECT j.status AS jobStatus,i.status AS itemStatus
       FROM install_jobs j
       JOIN install_job_items i ON i.job_id=j.id
       WHERE j.id=? AND j.deleted_at IS NULL AND i.id=? AND i.deleted_at IS NOT NULL
         AND i.deletion_source='item' AND i.deletion_batch_id=?
       FOR UPDATE`,
      [jobId, item.id, item.deletionBatchId],
    );
    const state = (stateRows as { jobStatus: string; itemStatus: string }[])[0];
    if (!state) {
      await connection.rollback();
      return NextResponse.json({ error: "รายการอุปกรณ์เปลี่ยนแปลงแล้ว กรุณาโหลดใหม่" }, { status: 409 });
    }
    const [activeRows] = await connection.execute(
      `SELECT id,status FROM install_job_items
       WHERE job_id=? AND deleted_at IS NULL
       ORDER BY id FOR UPDATE`,
      [jobId],
    );
    const activeItems = activeRows as { id: string; status: string }[];
    if (state.jobStatus === "done" &&
        (state.itemStatus !== "done" || activeItems.some((activeItem) => activeItem.status !== "done"))) {
      await connection.rollback();
      return NextResponse.json({ error: "SO ที่เสร็จแล้วต้องมี S/N ที่ใช้งานอยู่และเสร็จแล้วเท่านั้น" }, { status: 409 });
    }

    const [result] = await connection.execute(
      `UPDATE install_job_items
       SET deleted_at=NULL,deleted_by=NULL,deletion_source=NULL,deletion_batch_id=NULL,
         purge_notified_at=NULL,updated_by=?
       WHERE id=? AND job_id=? AND deleted_at IS NOT NULL
         AND deletion_source='item' AND deletion_batch_id=?`,
      [user.id, item.id, jobId, item.deletionBatchId],
    );
    if ((result as { affectedRows: number }).affectedRows !== 1) {
      await connection.rollback();
      return NextResponse.json({ error: "รายการอุปกรณ์เปลี่ยนแปลงแล้ว กรุณาโหลดใหม่" }, { status: 409 });
    }

    await connection.execute(
      `INSERT INTO item_progress_logs
       (id,item_id,serial_number_snapshot,task_name_snapshot,action,old_data,new_data,changed_by)
       VALUES (?,?,?,?,'restored',?,?,?)`,
      [
        randomUUID(),
        item.id,
        item.serialNumber,
        item.itemName,
        JSON.stringify({
          deletedAt: item.deletedAt,
          deletedBy: item.deletedBy,
          deletionSource: item.deletionSource,
          deletionBatchId: item.deletionBatchId,
        }),
        JSON.stringify({ deletedAt: null, deletionSource: null, deletionBatchId: null }),
        user.id,
      ],
    );
    await writeAuditLog(connection, user.id, "job.item_restored", "install_job_item", item.id, {
      jobId,
      deletionBatchId: item.deletionBatchId,
    });
    await connection.commit();
    return NextResponse.json({ ok: true, itemId: item.id });
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch { /* The connection may already be closed. */ }
    }
    if (error && typeof error === "object" && "code" in error && error.code === "ER_DUP_ENTRY") {
      return NextResponse.json({ error: "Serial Number นี้ถูกใช้งานแล้ว จึงกู้คืนรายการไม่ได้" }, { status: 409 });
    }
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์กู้คืนรายการอุปกรณ์" : "กู้คืนรายการอุปกรณ์ไม่สำเร็จ" }, { status });
  } finally {
    connection?.release();
  }
}
