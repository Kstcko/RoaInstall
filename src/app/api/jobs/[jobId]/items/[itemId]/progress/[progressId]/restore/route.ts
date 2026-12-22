import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { validateCsrfToken } from "@/lib/csrf";
import {
  isAssignedItemWriter,
  lockActiveItemProgressScope,
  lockItemProgress,
  progressUuidPattern,
  writeItemProgressLog,
} from "@/lib/item-progress";

type RouteContext = { params: Promise<{ jobId: string; itemId: string; progressId: string }> };

function failure(error: unknown) {
  const forbidden = error instanceof Error && error.message === "FORBIDDEN";
  return NextResponse.json(
    { error: forbidden ? "ไม่มีสิทธิ์กู้คืน Progress" : "ไม่สามารถกู้คืน Progress ได้" },
    { status: forbidden ? 403 : 503 },
  );
}

export async function PATCH(request: Request, context: RouteContext) {
  let connection: Awaited<ReturnType<ReturnType<typeof getDatabase>["getConnection"]>> | undefined;
  let transactionStarted = false;
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    if (!["head_technician", "technician"].includes(user.role)) {
      return NextResponse.json({ error: "Role นี้ไม่สามารถจัดการ Progress ได้" }, { status: 403 });
    }
    await requirePermission(user.id, "progress.restore");

    const { jobId, itemId, progressId } = await context.params;
    if (![jobId, itemId, progressId].every((id) => progressUuidPattern.test(id))) {
      return NextResponse.json({ error: "รหัสงาน รายการ หรือ Progress ไม่ถูกต้อง" }, { status: 400 });
    }
    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    connection = await getDatabase().getConnection();
    await connection.beginTransaction();
    transactionStarted = true;
    const item = await lockActiveItemProgressScope(connection, jobId, itemId);
    if (!item) {
      await connection.rollback();
      transactionStarted = false;
      return NextResponse.json({ error: "ไม่พบรายการอุปกรณ์ในงานที่ใช้งานอยู่" }, { status: 404 });
    }
    if (!isAssignedItemWriter(user.role, user.id, item)) {
      await connection.rollback();
      transactionStarted = false;
      return NextResponse.json({ error: "ไม่มีสิทธิ์กู้คืน Progress ในรายการนี้" }, { status: 403 });
    }
    const progress = await lockItemProgress(connection, itemId, progressId, true);
    if (!progress) {
      await connection.rollback();
      transactionStarted = false;
      return NextResponse.json({ error: "ไม่พบ Progress ที่ถูกลบในรายการนี้" }, { status: 404 });
    }

    const [result] = await connection.execute(
      `UPDATE item_progress
       SET deleted_at=NULL,deleted_by=NULL,deletion_source=NULL,deletion_batch_id=NULL,
         purge_notified_at=NULL,updated_by=?
       WHERE id=? AND item_id=? AND deleted_at IS NOT NULL`,
      [user.id, progressId, itemId],
    );
    if ((result as { affectedRows: number }).affectedRows !== 1) {
      await connection.rollback();
      transactionStarted = false;
      return NextResponse.json({ error: "Progress เปลี่ยนแปลงแล้ว กรุณาโหลดใหม่" }, { status: 409 });
    }
    await writeItemProgressLog(
      connection,
      item,
      progressId,
      progress.taskName,
      "restored",
      {
        deletedAt: progress.deletedAt,
        deletedBy: progress.deletedBy,
        deletionSource: progress.deletionSource,
        deletionBatchId: progress.deletionBatchId,
        purgeNotifiedAt: progress.purgeNotifiedAt,
      },
      { deletedAt: null, deletedBy: null, deletionSource: null, deletionBatchId: null, purgeNotifiedAt: null },
      user.id,
    );
    await connection.commit();
    transactionStarted = false;
    return NextResponse.json({ ok: true, progressId });
  } catch (error) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("[api/item-progress/restore] rollback failed", {
          name: rollbackError instanceof Error ? rollbackError.name : "UnknownError",
        });
      }
    }
    return failure(error);
  } finally {
    connection?.release();
  }
}
