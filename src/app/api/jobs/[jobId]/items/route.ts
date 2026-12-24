// ไฟล์นี้จัดการรายการอุปกรณ์ในงานติดตั้ง เช่น เพิ่ม แก้ หรือลบรายการ
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { canAssignSupervisor, requirePermission } from "@/lib/permissions";
import { readJsonObject } from "@/lib/request";
import { writeAuditLog } from "@/lib/audit";
import { validateCsrfToken } from "@/lib/csrf";
import { syncJobStatusFromItems } from "@/lib/job-status";
import {
  areValidItemAssignees,
  hasItemMachineDetailsChanged,
  lockAssignmentUsersInOrder,
  saveItemAssignment,
} from "@/lib/item-assignments";

type Context = { params: Promise<{ jobId: string }> };
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(request: Request, context: Context) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    await requirePermission(user.id, "jobs.view");
    const includeTrash = new URL(request.url).searchParams.get("trash") === "1";
    if (includeTrash) await requirePermission(user.id, "trash.view");
    const { jobId } = await context.params;
    if (!uuidPattern.test(jobId)) return NextResponse.json({ error: "รหัสงานไม่ถูกต้อง" }, { status: 400 });
    const deletedColumns = includeTrash
      ? ",i.deleted_at AS deletedAt,i.deleted_by AS deletedBy,i.deletion_source AS deletionSource,i.deletion_batch_id AS deletionBatchId"
      : "";
    const deletedFilter = includeTrash ? "i.deleted_at IS NOT NULL" : "i.deleted_at IS NULL";
    const orderBy = includeTrash ? "i.deleted_at DESC,i.id" : "i.created_at,i.id";
    const [rows] = await getDatabase().execute(
      `SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber,i.status,
        i.department,COALESCE(ia.main_assignee_id,i.assigned_user_id) AS assignedUserId,
        ia.assistant_assignee_id AS assistantUserId,main.display_name AS assignedUser,
        assistant.display_name AS assistant${deletedColumns}
       FROM install_job_items i
       LEFT JOIN item_assignments ia ON ia.item_id=i.id
       LEFT JOIN users main ON main.id=COALESCE(ia.main_assignee_id,i.assigned_user_id)
       LEFT JOIN users assistant ON assistant.id=ia.assistant_assignee_id
       JOIN install_jobs j ON j.id=i.job_id
       WHERE i.job_id=? AND ${deletedFilter} AND j.deleted_at IS NULL
       ORDER BY ${orderBy}`,
      [jobId],
    );
    return NextResponse.json({ items: rows });
  } catch (error) {
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์ดูรายการอุปกรณ์" : "โหลดรายการอุปกรณ์ไม่สำเร็จ" }, { status });
  }
}

export async function PUT(request: Request, context: Context) {
  let connection: Awaited<ReturnType<ReturnType<typeof getDatabase>["getConnection"]>> | undefined;
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    if (user.role === "technician") await requirePermission(user.id, "jobs.assign_supervisor");
    else if (user.role !== "head_technician") await requirePermission(user.id, "jobs.update");
    const { jobId } = await context.params;
    if (!uuidPattern.test(jobId)) return NextResponse.json({ error: "รหัสงานไม่ถูกต้อง" }, { status: 400 });
    const body = await readJsonObject(request);
    if (!body || !Array.isArray(body.items) || body.items.length > 100) return NextResponse.json({ error: "รายการอุปกรณ์ไม่ถูกต้อง" }, { status: 400 });

    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    const items = body.items.map((value) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return null;
      const item = value as Record<string, unknown>;
      const itemName = typeof item.itemName === "string" ? item.itemName.trim() : "";
      const serialNumber = typeof item.serialNumber === "string" ? item.serialNumber.trim() : "";
      const department = typeof item.department === "string" ? item.department.trim() : "";
      const assignedUserId = typeof item.assignedUserId === "string" && item.assignedUserId ? item.assignedUserId.toLowerCase() : null;
      const assistantUserId = typeof item.assistantUserId === "string" && item.assistantUserId ? item.assistantUserId.toLowerCase() : null;
      if (!itemName || itemName.length > 255 || !serialNumber || serialNumber.length > 100 ||
          department.length > 160 || (assignedUserId && !uuidPattern.test(assignedUserId)) ||
          (assistantUserId && !uuidPattern.test(assistantUserId)) || (assistantUserId && !assignedUserId)) return null;
      const id = typeof item.id === "string" && item.id ? item.id.toLowerCase() : null;
      if (id && !uuidPattern.test(id)) return null;
      return { id, itemName, serialNumber, department: department || null, assignedUserId, assistantUserId };
    });
    if (items.some((item) => item === null)) return NextResponse.json({ error: "กรุณาตรวจชื่ออุปกรณ์ Serial Number และแผนก" }, { status: 400 });
    const normalizedItems = items as { id: string | null; itemName: string; serialNumber: string; department: string | null; assignedUserId: string | null; assistantUserId: string | null }[];
    const itemIds = normalizedItems.map((item) => item.id?.toLowerCase()).filter((id): id is string => Boolean(id));
    if (new Set(itemIds).size !== itemIds.length) {
      return NextResponse.json({ error: "รหัสรายการอุปกรณ์ซ้ำกัน" }, { status: 400 });
    }
    const serials = normalizedItems.map((item) => item.serialNumber?.toLowerCase()).filter((value): value is string => Boolean(value));
    if (new Set(serials).size !== serials.length) return NextResponse.json({ error: "Serial Number ซ้ำกันในงานเดียวกัน" }, { status: 400 });

    connection = await getDatabase().getConnection();
    await connection.beginTransaction();
    const assigneeIds = [...new Set(normalizedItems.flatMap((item) =>
      [item.assignedUserId, item.assistantUserId].filter((value): value is string => Boolean(value))))];
    const lockedAssignees = await lockAssignmentUsersInOrder(connection, assigneeIds);
    const [jobRows] = await connection.execute(
      "SELECT id,status FROM install_jobs WHERE id=? AND deleted_at IS NULL FOR UPDATE",
      [jobId],
    );
    const job = (jobRows as { id: string; status: string }[])[0];
    if (!job) {
      await connection.rollback();
      return NextResponse.json({ error: "ไม่พบงาน" }, { status: 404 });
    }
    const [existingRows] = await connection.execute(
      `SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber,i.department,
        i.status,
        COALESCE(ia.main_assignee_id,i.assigned_user_id) AS assignedUserId,
        ia.assistant_assignee_id AS assistantUserId
       FROM install_job_items i LEFT JOIN item_assignments ia ON ia.item_id=i.id
       WHERE i.job_id=? AND i.deleted_at IS NULL
       ORDER BY i.id FOR UPDATE`,
      [jobId],
    );
    const existing = existingRows as {
      id: string;
      itemName: string;
      serialNumber: string;
      department: string | null;
      status: string;
      assignedUserId: string | null;
      assistantUserId: string | null;
    }[];
    const existingMap = new Map(existing.map((item) => [item.id.toLowerCase(), item]));
    if (normalizedItems.some((item) => item.id && !existingMap.has(item.id))) {
      await connection.rollback();
      return NextResponse.json({ error: "พบรายการอุปกรณ์ที่ไม่ได้อยู่ในงานนี้" }, { status: 400 });
    }
    if (job.status === "done" && (
      normalizedItems.length === 0 ||
      normalizedItems.some((item) => !item.id || existingMap.get(item.id)?.status !== "done")
    )) {
      await connection.rollback();
      return NextResponse.json({ error: "SO ที่เสร็จแล้วต้องมี S/N ที่ใช้งานอยู่และเสร็จแล้วเท่านั้น" }, { status: 409 });
    }
    const retainedIds = new Set(normalizedItems.map((item) => item.id?.toLowerCase()).filter((itemId): itemId is string => Boolean(itemId)));
    const retainedExisting = existing.filter((item) => retainedIds.has(item.id.toLowerCase()));
    const retainedNext = normalizedItems.filter((item) => item.id);
    const deletedItems = existing.filter((item) => !retainedIds.has(item.id.toLowerCase()));
    const deletedItemsWithAssignments = deletedItems.filter((item) =>
      Boolean(item.assignedUserId || item.assistantUserId));
    if (["head_technician", "technician"].includes(user.role) &&
        (normalizedItems.some((item) => !item.id) ||
         hasItemMachineDetailsChanged(retainedExisting, retainedNext))) {
      await connection.rollback();
      return NextResponse.json({ error: "ไม่มีสิทธิ์แก้ไขข้อมูลเครื่องจักร" }, { status: 403 });
    }
    if (user.role === "head_technician" && deletedItems.length > 0) {
      await connection.rollback();
      return NextResponse.json({ error: "Head Technician ไม่สามารถลบ S/N ได้" }, { status: 403 });
    }
    if (["technician", "intern", "user"].includes(user.role) && (deletedItems.length > 0)) {
      await connection.rollback();
      return NextResponse.json({ error: "Role นี้ไม่มีสิทธิ์ลบ S/N" }, { status: 403 });
    }
    if (["admin", "store"].includes(user.role) && deletedItemsWithAssignments.length > 0) {
      await connection.rollback();
      return NextResponse.json({ error: "ต้องให้ Head Technician ยกเลิก Main/Assistant Assignment ก่อนลบ S/N" }, { status: 409 });
    }
    const assignmentsChanged = normalizedItems.some((item) => {
      if (!item.id) return Boolean(item.assignedUserId || item.assistantUserId);
      const previous = existingMap.get(item.id.toLowerCase());
      return !previous ||
        (item.assignedUserId?.toLowerCase() ?? null) !== (previous.assignedUserId?.toLowerCase() ?? null) ||
        (item.assistantUserId?.toLowerCase() ?? null) !== (previous.assistantUserId?.toLowerCase() ?? null);
    });
    if (assignmentsChanged && !canAssignSupervisor(user.role)) {
      await connection.rollback();
      return NextResponse.json({ error: "ไม่มีสิทธิ์มอบหมายงานช่าง" }, { status: 403 });
    }
    if (assignmentsChanged && user.role !== "technician") {
      await requirePermission(user.id, "jobs.assign_supervisor");
    }
    if (!areValidItemAssignees(lockedAssignees, normalizedItems.map((item) => ({
      mainAssigneeId: item.assignedUserId,
      assistantAssigneeId: item.assistantUserId,
    })))) {
      await connection.rollback();
      return NextResponse.json({ error: "พบผู้รับผิดชอบที่ไม่มีสิทธิ์หรือปิดใช้งานแล้ว" }, { status: 400 });
    }
    const deletionBatchId = randomUUID();
    for (const existingItem of existing) {
      if (!retainedIds.has(existingItem.id.toLowerCase())) {
        if (existingItem.assignedUserId || existingItem.assistantUserId) {
          await saveItemAssignment(connection, existingItem.id, existingItem.serialNumber, {
            mainAssigneeId: null,
            assistantAssigneeId: null,
          }, user.id);
        }
        await connection.execute(
          `UPDATE install_job_items SET deleted_at=UTC_TIMESTAMP(3),deleted_by=?,
            deletion_source='item',deletion_batch_id=?,updated_by=? WHERE id=?`,
          [user.id, deletionBatchId, user.id, existingItem.id],
        );
      }
    }
    for (const item of normalizedItems) {
      const itemId = item.id || randomUUID();
      const oldItem = item.id ? existingMap.get(item.id.toLowerCase()) : undefined;
      if (oldItem) {
        if (hasItemMachineDetailsChanged([oldItem], [item])) {
          await connection.execute(
            `UPDATE install_job_items SET item_name=?,serial_number=?,department=?,updated_by=?
             WHERE id=? AND deleted_at IS NULL`,
            [item.itemName, item.serialNumber, item.department, user.id, itemId],
          );
        }
      } else {
        await connection.execute(
          `INSERT INTO install_job_items
           (id,job_id,item_name,serial_number,department,created_by,updated_by)
           VALUES (?,?,?,?,?,?,?)`,
          [itemId, jobId, item.itemName, item.serialNumber, item.department, user.id, user.id],
        );
      }
      await saveItemAssignment(connection, itemId, item.serialNumber, {
        mainAssigneeId: item.assignedUserId,
        assistantAssigneeId: item.assistantUserId,
      }, user.id);
    }
    if (job.status === "done") {
      const [finalRows] = await connection.execute(
        `SELECT id,status FROM install_job_items
         WHERE job_id=? AND deleted_at IS NULL
         ORDER BY id FOR UPDATE`,
        [jobId],
      );
      const finalItems = finalRows as { id: string; status: string }[];
      if (finalItems.length === 0 || finalItems.some((item) => item.status !== "done")) {
        await connection.rollback();
        return NextResponse.json({ error: "SO ที่เสร็จแล้วต้องมี S/N ที่ใช้งานอยู่และเสร็จแล้วเท่านั้น" }, { status: 409 });
      }
    }
    await syncJobStatusFromItems(connection, jobId, user.id);
    await writeAuditLog(connection, user.id, "job.items_updated", "install_job", jobId, { itemCount: normalizedItems.length });
    await connection.commit();
    return NextResponse.json({ ok: true, count: normalizedItems.length });
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch { /* The connection may already be closed. */ }
    }
    if (error && typeof error === "object" && "code" in error && error.code === "ER_DUP_ENTRY") {
      return NextResponse.json({ error: "Serial Number ซ้ำกับข้อมูลเดิม" }, { status: 409 });
    }
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์แก้รายการอุปกรณ์" : "บันทึกรายการอุปกรณ์ไม่สำเร็จ" }, { status });
  } finally {
    connection?.release();
  }
}
