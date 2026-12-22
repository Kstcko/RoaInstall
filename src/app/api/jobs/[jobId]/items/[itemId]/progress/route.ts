import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { readJsonObject } from "@/lib/request";
import { validateCsrfToken } from "@/lib/csrf";
import {
  getActiveItemProgressScope,
  isAssignedItemWriter,
  isValidProgressAssignee,
  lockActiveItemProgressScope,
  normalizeOptionalAssignee,
  normalizeTaskDescription,
  normalizeTaskName,
  progressUuidPattern,
  writeItemProgressLog,
} from "@/lib/item-progress";

type RouteContext = { params: Promise<{ jobId: string; itemId: string }> };
const allowedCreateFields = new Set(["task_name", "task_description", "assigned_user_id"]);

function failure(error: unknown, fallback: string) {
  const forbidden = error instanceof Error && error.message === "FORBIDDEN";
  return NextResponse.json(
    { error: forbidden ? "ไม่มีสิทธิ์ทำรายการ Progress" : fallback },
    { status: forbidden ? 403 : 503 },
  );
}

export async function GET(_request: Request, context: RouteContext) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    await requirePermission(user.id, "progress.view");

    const { jobId, itemId } = await context.params;
    if (!progressUuidPattern.test(jobId) || !progressUuidPattern.test(itemId)) {
      return NextResponse.json({ error: "รหัสงานหรือรายการไม่ถูกต้อง" }, { status: 400 });
    }

    const database = getDatabase();
    const item = await getActiveItemProgressScope(database, jobId, itemId);
    if (!item) return NextResponse.json({ error: "ไม่พบรายการอุปกรณ์ในงานที่ใช้งานอยู่" }, { status: 404 });

    const [rows] = await database.execute(
      `SELECT p.id,p.item_id AS itemId,p.task_name AS taskName,
        p.task_description AS taskDescription,p.status,p.assigned_user_id AS assignedUserId,
        p.started_at AS startedAt,p.completed_at AS completedAt,p.created_by AS createdBy,
        p.updated_by AS updatedBy,p.created_at AS createdAt,p.updated_at AS updatedAt
       FROM item_progress p
       WHERE p.item_id=? AND p.deleted_at IS NULL
       ORDER BY p.created_at,p.id`,
      [itemId],
    );
    return NextResponse.json({ progress: rows });
  } catch (error) {
    return failure(error, "ไม่สามารถโหลด Progress ได้");
  }
}

export async function POST(request: Request, context: RouteContext) {
  let connection: Awaited<ReturnType<ReturnType<typeof getDatabase>["getConnection"]>> | undefined;
  let transactionStarted = false;
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    if (!["head_technician", "technician"].includes(user.role)) {
      return NextResponse.json({ error: "Role นี้ไม่สามารถจัดการ Progress ได้" }, { status: 403 });
    }
    await requirePermission(user.id, "progress.create");

    const { jobId, itemId } = await context.params;
    if (!progressUuidPattern.test(jobId) || !progressUuidPattern.test(itemId)) {
      return NextResponse.json({ error: "รหัสงานหรือรายการไม่ถูกต้อง" }, { status: 400 });
    }

    const body = await readJsonObject(request);
    if (!body || Object.keys(body).some((key) => !allowedCreateFields.has(key))) {
      return NextResponse.json({ error: "ข้อมูล Progress ไม่ถูกต้อง" }, { status: 400 });
    }
    const taskName = normalizeTaskName(body.task_name);
    const taskDescription = normalizeTaskDescription(body.task_description ?? null);
    const assignedUserId = normalizeOptionalAssignee(body.assigned_user_id ?? null);
    if (taskName === undefined || taskDescription === undefined || assignedUserId === undefined) {
      return NextResponse.json({ error: "กรุณาตรวจสอบรายละเอียด Progress และผู้รับมอบหมาย" }, { status: 400 });
    }
    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    const database = getDatabase();
    connection = await database.getConnection();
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
      return NextResponse.json({ error: "ไม่มีสิทธิ์เพิ่ม Progress ในรายการนี้" }, { status: 403 });
    }
    if (assignedUserId && !(await isValidProgressAssignee(connection, assignedUserId))) {
      await connection.rollback();
      transactionStarted = false;
      return NextResponse.json({ error: "ผู้รับมอบหมายต้องเป็นบัญชีที่ใช้งานได้ตาม Role ที่อนุญาต" }, { status: 400 });
    }

    const progressId = randomUUID();
    await connection.execute(
      `INSERT INTO item_progress
       (id,item_id,task_name,task_description,status,assigned_user_id,created_by,updated_by)
       VALUES (?,?,?,?,'waiting',?,?,?)`,
      [progressId, itemId, taskName, taskDescription, assignedUserId, user.id, user.id],
    );
    await writeItemProgressLog(
      connection,
      item,
      progressId,
      taskName,
      "created",
      null,
      { task_name: taskName, task_description: taskDescription, status: "waiting", assigned_user_id: assignedUserId },
      user.id,
    );
    if (assignedUserId) {
      await writeItemProgressLog(
        connection,
        item,
        progressId,
        taskName,
        "assigned",
        { assigned_user_id: null },
        { assigned_user_id: assignedUserId },
        user.id,
      );
    }
    await connection.commit();
    transactionStarted = false;
    return NextResponse.json({
      progress: {
        id: progressId,
        itemId,
        taskName,
        taskDescription,
        status: "waiting",
        assignedUserId,
        startedAt: null,
        completedAt: null,
      },
    }, { status: 201 });
  } catch (error) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("[api/item-progress][POST] rollback failed", {
          name: rollbackError instanceof Error ? rollbackError.name : "UnknownError",
        });
      }
    }
    return failure(error, "ไม่สามารถสร้าง Progress ได้");
  } finally {
    connection?.release();
  }
}
