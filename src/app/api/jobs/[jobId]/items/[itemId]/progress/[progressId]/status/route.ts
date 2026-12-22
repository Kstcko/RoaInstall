import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { readJsonObject } from "@/lib/request";
import { validateCsrfToken } from "@/lib/csrf";
import {
  isAssignedItemWriter,
  lockActiveItemProgressScope,
  lockItemProgress,
  progressUuidPattern,
  writeItemProgressLog,
} from "@/lib/item-progress";

type RouteContext = { params: Promise<{ jobId: string; itemId: string; progressId: string }> };
const allowedStatuses = new Set(["waiting", "progress", "done"]);

function failure(error: unknown) {
  const forbidden = error instanceof Error && error.message === "FORBIDDEN";
  return NextResponse.json(
    { error: forbidden ? "ไม่มีสิทธิ์เปลี่ยนสถานะ Progress" : "ไม่สามารถเปลี่ยนสถานะ Progress ได้" },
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
    await requirePermission(user.id, "progress.change_status");

    const { jobId, itemId, progressId } = await context.params;
    if (![jobId, itemId, progressId].every((id) => progressUuidPattern.test(id))) {
      return NextResponse.json({ error: "รหัสงาน รายการ หรือ Progress ไม่ถูกต้อง" }, { status: 400 });
    }
    const body = await readJsonObject(request);
    if (!body || Object.keys(body).length !== 1 || typeof body.status !== "string" ||
        !allowedStatuses.has(body.status)) {
      return NextResponse.json({ error: "สถานะ Progress ไม่ถูกต้อง" }, { status: 400 });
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
      return NextResponse.json({ error: "ไม่มีสิทธิ์เปลี่ยนสถานะ Progress ในรายการนี้" }, { status: 403 });
    }
    const progress = await lockItemProgress(connection, itemId, progressId);
    if (!progress) {
      await connection.rollback();
      transactionStarted = false;
      return NextResponse.json({ error: "ไม่พบ Progress ในรายการนี้" }, { status: 404 });
    }

    const nextStatus = body.status as "waiting" | "progress" | "done";
    if (progress.status !== nextStatus) {
      const stateUpdate = nextStatus === "waiting"
        ? "status=?,started_at=NULL,completed_at=NULL"
        : nextStatus === "progress"
          ? `status=?,started_at=${progress.status === "waiting" ? "UTC_TIMESTAMP(3)" : "COALESCE(started_at,UTC_TIMESTAMP(3))"},completed_at=NULL`
          : "status=?,started_at=COALESCE(started_at,UTC_TIMESTAMP(3)),completed_at=UTC_TIMESTAMP(3)";
      await connection.execute(
        `UPDATE item_progress SET ${stateUpdate},updated_by=?
         WHERE id=? AND item_id=? AND deleted_at IS NULL`,
        [nextStatus, user.id, progressId, itemId],
      );
      const [timestampRows] = await connection.execute(
        `SELECT started_at AS startedAt,completed_at AS completedAt
         FROM item_progress WHERE id=? AND item_id=? AND deleted_at IS NULL`,
        [progressId, itemId],
      );
      const timestamps = (timestampRows as { startedAt: Date | string | null; completedAt: Date | string | null }[])[0];
      if (!timestamps) throw new Error("PROGRESS_STATUS_TIMESTAMP_MISSING");
      await writeItemProgressLog(
        connection,
        item,
        progressId,
        progress.taskName,
        "status_changed",
        { status: progress.status, started_at: progress.startedAt, completed_at: progress.completedAt },
        { status: nextStatus, started_at: timestamps.startedAt, completed_at: timestamps.completedAt },
        user.id,
      );
    }
    await connection.commit();
    transactionStarted = false;
    return NextResponse.json({ ok: true, status: nextStatus });
  } catch (error) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("[api/item-progress/status] rollback failed", {
          name: rollbackError instanceof Error ? rollbackError.name : "UnknownError",
        });
      }
    }
    return failure(error);
  } finally {
    connection?.release();
  }
}
