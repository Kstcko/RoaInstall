import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { readJsonObject } from "@/lib/request";
import { validateCsrfToken } from "@/lib/csrf";
import {
  isAssignedItemWriter,
  isValidProgressAssignee,
  lockActiveItemProgressScope,
  lockItemProgress,
  normalizeOptionalAssignee,
  normalizeTaskDescription,
  normalizeTaskName,
  progressUuidPattern,
  writeItemProgressLog,
} from "@/lib/item-progress";

type RouteContext = { params: Promise<{ jobId: string; itemId: string; progressId: string }> };
const allowedUpdateFields = new Set(["task_name", "task_description", "assigned_user_id"]);

function failure(error: unknown, fallback: string) {
  const forbidden = error instanceof Error && error.message === "FORBIDDEN";
  return NextResponse.json(
    { error: forbidden ? "ไม่มีสิทธิ์ทำรายการ Progress" : fallback },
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
    await requirePermission(user.id, "progress.update");

    const { jobId, itemId, progressId } = await context.params;
    if (![jobId, itemId, progressId].every((id) => progressUuidPattern.test(id))) {
      return NextResponse.json({ error: "รหัสงาน รายการ หรือ Progress ไม่ถูกต้อง" }, { status: 400 });
    }

    const body = await readJsonObject(request);
    const entries = body ? Object.entries(body) : [];
    if (!body || !entries.length || entries.some(([key]) => !allowedUpdateFields.has(key))) {
      return NextResponse.json({ error: "ข้อมูล Progress ไม่ถูกต้อง" }, { status: 400 });
    }
    const taskName = Object.prototype.hasOwnProperty.call(body, "task_name")
      ? normalizeTaskName(body.task_name)
      : undefined;
    const taskDescription = Object.prototype.hasOwnProperty.call(body, "task_description")
      ? normalizeTaskDescription(body.task_description)
      : undefined;
    const assignedUserId = Object.prototype.hasOwnProperty.call(body, "assigned_user_id")
      ? normalizeOptionalAssignee(body.assigned_user_id)
      : undefined;
    if ((Object.prototype.hasOwnProperty.call(body, "task_name") && taskName === undefined) ||
        (Object.prototype.hasOwnProperty.call(body, "task_description") && taskDescription === undefined) ||
        (Object.prototype.hasOwnProperty.call(body, "assigned_user_id") && assignedUserId === undefined)) {
      return NextResponse.json({ error: "กรุณาตรวจสอบรายละเอียด Progress และผู้รับมอบหมาย" }, { status: 400 });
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
      return NextResponse.json({ error: "ไม่มีสิทธิ์แก้ Progress ในรายการนี้" }, { status: 403 });
    }
    const progress = await lockItemProgress(connection, itemId, progressId);
    if (!progress) {
      await connection.rollback();
      transactionStarted = false;
      return NextResponse.json({ error: "ไม่พบ Progress ในรายการนี้" }, { status: 404 });
    }

    const nextTaskName = taskName ?? progress.taskName;
    const nextTaskDescription = taskDescription === undefined ? progress.taskDescription : taskDescription;
    const nextAssignedUserId = assignedUserId === undefined ? progress.assignedUserId : assignedUserId;
    if (Object.prototype.hasOwnProperty.call(body, "assigned_user_id") &&
        nextAssignedUserId !== null &&
        !(await isValidProgressAssignee(connection, nextAssignedUserId))) {
      await connection.rollback();
      transactionStarted = false;
      return NextResponse.json({ error: "ผู้รับมอบหมายต้องเป็นบัญชีช่างที่ใช้งานได้" }, { status: 400 });
    }

    const taskDetailsChanged = nextTaskName !== progress.taskName ||
      nextTaskDescription !== progress.taskDescription;
    const assignmentChanged = (nextAssignedUserId?.toLowerCase() ?? null) !==
      (progress.assignedUserId?.toLowerCase() ?? null);
    if (taskDetailsChanged || assignmentChanged) {
      await connection.execute(
        `UPDATE item_progress
         SET task_name=?,task_description=?,assigned_user_id=?,updated_by=?
         WHERE id=? AND item_id=? AND deleted_at IS NULL`,
        [nextTaskName, nextTaskDescription, nextAssignedUserId, user.id, progressId, itemId],
      );
      if (taskDetailsChanged) {
        await writeItemProgressLog(
          connection,
          item,
          progressId,
          nextTaskName,
          "updated",
          { task_name: progress.taskName, task_description: progress.taskDescription },
          { task_name: nextTaskName, task_description: nextTaskDescription },
          user.id,
        );
      }
      if (assignmentChanged) {
        await writeItemProgressLog(
          connection,
          item,
          progressId,
          nextTaskName,
          nextAssignedUserId ? "assigned" : "unassigned",
          { assigned_user_id: progress.assignedUserId },
          { assigned_user_id: nextAssignedUserId },
          user.id,
        );
      }
    }
    await connection.commit();
    transactionStarted = false;
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("[api/item-progress][PATCH] rollback failed", {
          name: rollbackError instanceof Error ? rollbackError.name : "UnknownError",
        });
      }
    }
    return failure(error, "ไม่สามารถแก้ไข Progress ได้");
  } finally {
    connection?.release();
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  let connection: Awaited<ReturnType<ReturnType<typeof getDatabase>["getConnection"]>> | undefined;
  let transactionStarted = false;
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    if (!["head_technician", "technician"].includes(user.role)) {
      return NextResponse.json({ error: "Role นี้ไม่สามารถจัดการ Progress ได้" }, { status: 403 });
    }
    await requirePermission(user.id, "progress.delete");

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
      return NextResponse.json({ error: "ไม่มีสิทธิ์ลบ Progress ในรายการนี้" }, { status: 403 });
    }
    const progress = await lockItemProgress(connection, itemId, progressId);
    if (!progress) {
      await connection.rollback();
      transactionStarted = false;
      return NextResponse.json({ error: "ไม่พบ Progress ในรายการนี้" }, { status: 404 });
    }

    const [result] = await connection.execute(
      `UPDATE item_progress
       SET deleted_at=UTC_TIMESTAMP(3),deleted_by=?,deletion_source='task',
         deletion_batch_id=NULL,purge_notified_at=NULL,updated_by=?
       WHERE id=? AND item_id=? AND deleted_at IS NULL`,
      [user.id, user.id, progressId, itemId],
    );
    if ((result as { affectedRows: number }).affectedRows !== 1) {
      await connection.rollback();
      transactionStarted = false;
      return NextResponse.json({ error: "Progress เปลี่ยนแปลงแล้ว กรุณาโหลดใหม่" }, { status: 409 });
    }
    const [deletedRows] = await connection.execute(
      "SELECT deleted_at AS deletedAt FROM item_progress WHERE id=? AND item_id=?",
      [progressId, itemId],
    );
    const deletedAt = (deletedRows as { deletedAt: Date | string | null }[])[0]?.deletedAt;
    if (deletedAt === null || deletedAt === undefined) throw new Error("PROGRESS_SOFT_DELETE_TIMESTAMP_MISSING");
    await writeItemProgressLog(
      connection,
      item,
      progressId,
      progress.taskName,
      "trashed",
      { deleted_at: null, deleted_by: null, deletion_source: null },
      {
        deleted_at: deletedAt,
        deleted_by: user.id,
        deletion_source: "task",
        deletion_batch_id: null,
        purge_notified_at: null,
      },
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
        console.error("[api/item-progress][DELETE] rollback failed", {
          name: rollbackError instanceof Error ? rollbackError.name : "UnknownError",
        });
      }
    }
    return failure(error, "ไม่สามารถลบ Progress ได้");
  } finally {
    connection?.release();
  }
}
