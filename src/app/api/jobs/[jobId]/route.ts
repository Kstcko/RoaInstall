// ไฟล์นี้ดึงและแก้ไขข้อมูลงานติดตั้งรายชิ้น (ดู แก้ หรือลบเข้าถังขยะ)
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { canAssignSupervisor, requirePermission } from "@/lib/permissions";
import { isIsoDate, readJsonObject } from "@/lib/request";
import { writeAuditLog } from "@/lib/audit";
import { validateCsrfToken } from "@/lib/csrf";
import {
  areValidItemAssignees,
  hasItemMachineDetailsChanged,
  isAssignableAssistant,
  isAssignableMainAssignee,
  lockAssignmentUsersInOrder,
  saveItemAssignment,
} from "@/lib/item-assignments";
import { hasInstallJobCustomerNameColumn } from "@/lib/install-jobs-schema";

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
    const hasCustomerName = await hasInstallJobCustomerNameColumn();
    const customerNameColumn = hasCustomerName ? "j.customer_name AS customerName" : "NULL AS customerName";
    const [rows] = await getDatabase().execute(
      `SELECT j.id,j.job_number AS jobNumber,j.job_name AS jobName,
        ${customerNameColumn},j.supervisor_id AS supervisorId,j.installation_assistant_name AS assistant,
        s.display_name AS supervisor,
        j.job_created_date AS createdDate,j.delivery_date AS deliveryDate,j.status,
        j.created_at AS createdAt,j.updated_at AS updatedAt
       FROM install_jobs j LEFT JOIN users s ON s.id=j.supervisor_id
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
    const allowedFields = new Set(["jobName", "customerName", "supervisorId", "assistantId", "createdDate", "deliveryDate", "items"]);
    const entries = body ? Object.entries(body) : [];
    if (!body || !entries.length || entries.some(([key]) => !allowedFields.has(key))) {
      return NextResponse.json({ error: "ข้อมูลที่ต้องการแก้ไขไม่ถูกต้อง" }, { status: 400 });
    }

    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    const assigning = "supervisorId" in body || "assistantId" in body;
    const editingJobFields = entries.some(([key]) =>
      ["jobName", "customerName", "createdDate", "deliveryDate"].includes(key));
    const editingItems = "items" in body;
    const editing = editingJobFields || editingItems;
    if (!assigning && !editing) return NextResponse.json({ error: "ไม่มีข้อมูลที่ต้องการแก้ไข" }, { status: 400 });
    if (actor.role === "technician") {
      return NextResponse.json({ error: "Technician ไม่สามารถแก้ไขข้อมูลงานหรือรายการอุปกรณ์ได้" }, { status: 403 });
    }
    if (editingJobFields && actor.role === "head_technician") {
      return NextResponse.json({ error: "Head Technician ไม่สามารถแก้ไขข้อมูล SO ได้" }, { status: 403 });
    }
    if (editingJobFields || (editingItems && actor.role !== "head_technician")) {
      await requirePermission(actor.id, "jobs.update");
    }
    if (body.customerName !== undefined && body.customerName !== null && typeof body.customerName !== "string") {
      return NextResponse.json({ error: "ชื่อลูกค้าไม่ถูกต้อง" }, { status: 400 });
    }
    const customerName = body.customerName === undefined || body.customerName === null
      ? null
      : body.customerName.trim() || null;
    if (customerName !== null && customerName.length > 255) {
      return NextResponse.json({ error: "ชื่อลูกค้าไม่ถูกต้อง" }, { status: 400 });
    }
    const hasCustomerName = "customerName" in body
      ? await hasInstallJobCustomerNameColumn()
      : false;
    if (customerName && !hasCustomerName) {
      return NextResponse.json(
        { error: "ยังไม่สามารถบันทึกชื่อลูกค้าได้ เนื่องจาก Schema ฐานข้อมูลยังไม่พร้อม" },
        { status: 503 },
      );
    }

    const db = getDatabase();
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const requestedSupervisorId = typeof body.supervisorId === "string"
        ? body.supervisorId.toLowerCase()
        : "";
      const requestedAssistantId = typeof body.assistantId === "string"
        ? body.assistantId.toLowerCase()
        : "";
      const requestedItemAssigneeIds = Array.isArray(body.items)
        ? body.items.flatMap((value) => {
          if (!value || typeof value !== "object" || Array.isArray(value)) return [];
          const item = value as Record<string, unknown>;
          return [item.assignedUserId, item.assistantUserId]
            .filter((id): id is string => typeof id === "string" && uuidPattern.test(id))
            .map((id) => id.toLowerCase());
        })
        : [];
      const assignmentUserIds = [
        requestedSupervisorId,
        requestedAssistantId,
        ...requestedItemAssigneeIds,
      ].filter((id) => uuidPattern.test(id));
      const lockedAssignmentUsers = await lockAssignmentUsersInOrder(connection, assignmentUserIds);
      const requestedSupervisor = lockedAssignmentUsers.get(requestedSupervisorId);
      const [rows] = await connection.execute(
        `SELECT job_number AS jobNumber,job_name AS jobName,supervisor_id AS supervisorId,status,
          installation_assistant_name AS assistantName,job_created_date AS createdDate,delivery_date AS deliveryDate
         FROM install_jobs WHERE id=? AND deleted_at IS NULL FOR UPDATE`,
        [jobId],
      );
      const current = (rows as { jobNumber: string; jobName: string | null; supervisorId: string; status: string; assistantName: string | null; createdDate: string; deliveryDate: string }[])[0];
      if (!current) {
        await connection.rollback();
        return NextResponse.json({ error: "ไม่พบงาน" }, { status: 404 });
      }

      const jobNumber = current.jobNumber;
      const jobName = body.jobName === undefined ? current.jobName : body.jobName === null ? null : typeof body.jobName === "string" ? body.jobName.trim() || null : "";
      // The database requires every job to retain a valid supervisor.
      const supervisorId = body.supervisorId === undefined
        ? current.supervisorId.toLowerCase()
        : (body.supervisorId === null || body.supervisorId === "") ? null
        : typeof body.supervisorId === "string" ? body.supervisorId.toLowerCase() : "";
      const assistantId = body.assistantId === undefined || body.assistantId === null || body.assistantId === ""
        ? null
        : typeof body.assistantId === "string" ? body.assistantId.toLowerCase() : "";
      const createdDate = body.createdDate === undefined ? String(current.createdDate).slice(0, 10) : typeof body.createdDate === "string" ? body.createdDate : "";
      const deliveryDate = body.deliveryDate === undefined ? String(current.deliveryDate).slice(0, 10) : typeof body.deliveryDate === "string" ? body.deliveryDate : "";
      if (!jobNumber || jobNumber.length > 100 || (jobName !== null && (typeof jobName !== "string" || jobName.length > 255)) || !supervisorId || !uuidPattern.test(supervisorId) || (assistantId !== null && !uuidPattern.test(assistantId)) || !isIsoDate(createdDate) || !isIsoDate(deliveryDate) || deliveryDate < createdDate) {
        await connection.rollback();
        return NextResponse.json({ error: "กรุณาตรวจสอบเลขที่งาน ผู้รับผิดชอบ และวันที่" }, { status: 400 });
      }

      let normalizedItems: {
        id: string | null;
        itemName: string;
        serialNumber: string;
        department: string | null;
        assignedUserId: string | null;
        assistantUserId: string | null;
      }[] | undefined;
      if (body.items !== undefined) {
        if (!Array.isArray(body.items) || body.items.length > 100) {
          await connection.rollback();
          return NextResponse.json({ error: "รายการอุปกรณ์ไม่ถูกต้อง" }, { status: 400 });
        }
        const parsedItems = body.items.map((value) => {
          if (!value || typeof value !== "object" || Array.isArray(value)) return null;
          const item = value as Record<string, unknown>;
          const itemName = typeof item.itemName === "string" ? item.itemName.trim() : "";
          const serialNumber = typeof item.serialNumber === "string" ? item.serialNumber.trim() : "";
          const department = typeof item.department === "string" ? item.department.trim() : "";
          const assignedUserId = typeof item.assignedUserId === "string" && item.assignedUserId ? item.assignedUserId.toLowerCase() : null;
          const assistantUserId = typeof item.assistantUserId === "string" && item.assistantUserId ? item.assistantUserId.toLowerCase() : null;
          const id = typeof item.id === "string" && item.id ? item.id.toLowerCase() : null;
          if (!itemName || itemName.length > 255 || !serialNumber || serialNumber.length > 100 || department.length > 160 ||
              (assignedUserId && !uuidPattern.test(assignedUserId)) || (assistantUserId && !uuidPattern.test(assistantUserId)) ||
              (assistantUserId && !assignedUserId) || (id && !uuidPattern.test(id))) return null;
          return { id, itemName, serialNumber, department: department || null, assignedUserId, assistantUserId };
        });
        if (parsedItems.some((item) => item === null)) {
          await connection.rollback();
          return NextResponse.json({ error: "กรุณาตรวจชื่ออุปกรณ์ Serial Number และแผนก" }, { status: 400 });
        }
        normalizedItems = parsedItems as {
          id: string | null;
          itemName: string;
          serialNumber: string;
          department: string | null;
          assignedUserId: string | null;
          assistantUserId: string | null;
        }[];
        if (current.status === "done" && normalizedItems.length === 0) {
          await connection.rollback();
          return NextResponse.json({ error: "SO ที่เสร็จแล้วต้องมี S/N ที่ใช้งานอย่างน้อยหนึ่งรายการ" }, { status: 409 });
        }
        const serials = normalizedItems.map((item) => item.serialNumber?.toLowerCase()).filter((value): value is string => Boolean(value));
        const itemIds = normalizedItems.map((item) => item.id?.toLowerCase()).filter((value): value is string => Boolean(value));
        if (new Set(serials).size !== serials.length || new Set(itemIds).size !== itemIds.length) {
          await connection.rollback();
          return NextResponse.json({ error: "Serial Number หรือรายการอุปกรณ์ซ้ำกันในงานเดียวกัน" }, { status: 400 });
        }
      }

      // ตรวจสิทธิ์มอบหมายเฉพาะเมื่อมีการเปลี่ยนแปลงจริง
      // ถ้าไม่มีการเปลี่ยน (ส่งค่าเดิมมา) ผู้ไม่มีสิทธิ์มอบหมายยังแก้ไขงานได้ตามปกติ
      const supervisorChanged = supervisorId !== current.supervisorId.toLowerCase();
      const assistantChanged = "assistantId" in body;
      if (supervisorChanged) {
        if (actor.role !== "head_technician" || !canAssignSupervisor(actor.role)) {
          await connection.rollback();
          return NextResponse.json({ error: "เฉพาะ Head Technician เท่านั้นที่เปลี่ยนหัวหน้างานได้" }, { status: 403 });
        }
        await requirePermission(actor.id, "jobs.assign_supervisor");
      }
      // เปลี่ยนผู้ช่วย: ใช้สิทธิ์ jobs.assign_supervisor ตามนโยบายเดิม
      if (assistantChanged) {
        if (actor.role !== "head_technician" || !canAssignSupervisor(actor.role)) {
          await connection.rollback();
          return NextResponse.json({ error: "เฉพาะ Head Technician เท่านั้นที่มอบหมายผู้ช่วยได้" }, { status: 403 });
        }
        await requirePermission(actor.id, "jobs.assign_supervisor");
      }
      if (!editing && !supervisorChanged && !assistantChanged) {
        await connection.rollback();
        return NextResponse.json({ ok: true });
      }

      let assistantName = current.assistantName;
      if (assistantChanged && assistantId) {
        const assistant = lockedAssignmentUsers.get(assistantId);
        if (!isAssignableAssistant(assistant)) {
          await connection.rollback();
          return NextResponse.json({ error: "ผู้ช่วยติดตั้งไม่ถูกต้อง" }, { status: 400 });
        }
        assistantName = assistant.displayName;
      } else if (assistantChanged) {
        assistantName = null;
      }

      if (supervisorChanged) {
        if (!isAssignableMainAssignee(requestedSupervisor)) {
          await connection.rollback();
          return NextResponse.json({ error: "หัวหน้าช่างไม่ถูกต้อง" }, { status: 400 });
        }
      }

      if (normalizedItems && current.status === "done") {
        if (normalizedItems.length === 0 || normalizedItems.some((item) => !item.id)) {
          await connection.rollback();
          return NextResponse.json({ error: "SO ที่เสร็จแล้วต้องมี S/N ที่ใช้งานอยู่และเสร็จแล้วเท่านั้น" }, { status: 409 });
        }
        const [activeRows] = await connection.execute(
          `SELECT id,status FROM install_job_items
           WHERE job_id=? AND deleted_at IS NULL
           ORDER BY id FOR UPDATE`,
          [jobId],
        );
        const activeItems = activeRows as { id: string; status: string }[];
        const activeById = new Map(activeItems.map((item) => [item.id.toLowerCase(), item]));
        if (activeItems.length === 0 ||
            normalizedItems.some((item) => activeById.get(item.id!.toLowerCase())?.status !== "done")) {
          await connection.rollback();
          return NextResponse.json({ error: "SO ที่เสร็จแล้วต้องมี S/N ที่ใช้งานอยู่และเสร็จแล้วเท่านั้น" }, { status: 409 });
        }
      }

      const updateFields = [
        "job_number=?",
        "job_name=?",
        "supervisor_id=?",
        "installation_assistant_name=?",
        "job_created_date=?",
        "delivery_date=?",
      ];
      const updateValues: (string | null)[] = [
        jobNumber,
        jobName,
        supervisorId,
        assistantName,
        createdDate,
        deliveryDate,
      ];
      if (hasCustomerName) {
        updateFields.push("customer_name=?");
        updateValues.push(customerName);
      }
      updateFields.push("updated_by=?");
      updateValues.push(actor.id, jobId);
      await connection.execute(
        `UPDATE install_jobs SET ${updateFields.join(",")} WHERE id=?`,
        updateValues,
      );
      if (normalizedItems) {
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
        const retainedIds = new Set(normalizedItems.map((item) => item.id?.toLowerCase()).filter((itemId): itemId is string => Boolean(itemId)));
        const retainedExisting = existing.filter((item) => retainedIds.has(item.id.toLowerCase()));
        const retainedNext = normalizedItems.filter((item) => item.id);
        const deletedItems = existing.filter((item) => !retainedIds.has(item.id.toLowerCase()));
        const deletedItemsWithAssignments = deletedItems.filter((item) =>
          Boolean(item.assignedUserId || item.assistantUserId));
        if (["technician", "head_technician"].includes(actor.role) &&
            (normalizedItems.some((item) => !item.id) ||
             hasItemMachineDetailsChanged(retainedExisting, retainedNext))) {
          await connection.rollback();
          return NextResponse.json({ error: "ไม่มีสิทธิ์แก้ไขข้อมูลเครื่องจักร" }, { status: 403 });
        }
        if (actor.role === "head_technician" && deletedItems.length > 0) {
          await connection.rollback();
          return NextResponse.json({ error: "Head Technician ไม่สามารถลบ S/N ได้" }, { status: 403 });
        }
        if (["technician", "intern", "user"].includes(actor.role) && deletedItems.length > 0) {
          await connection.rollback();
          return NextResponse.json({ error: "Role นี้ไม่มีสิทธิ์ลบ S/N" }, { status: 403 });
        }
        if (["admin", "store"].includes(actor.role) && deletedItemsWithAssignments.length > 0) {
          await connection.rollback();
          return NextResponse.json({ error: "ต้องให้ Head Technician ยกเลิก Main/Assistant Assignment ก่อนลบ S/N" }, { status: 409 });
        }
        const nextMap = new Map(normalizedItems.filter((item) => item.id).map((item) => [
          item.id!.toLowerCase(),
          { main: item.assignedUserId?.toLowerCase() ?? null, assistant: item.assistantUserId?.toLowerCase() ?? null },
        ]));
        const assignmentsChanged = retainedExisting.some((item) => {
          const next = nextMap.get(item.id.toLowerCase());
          return next && (
            next.main !== (item.assignedUserId?.toLowerCase() ?? null) ||
            next.assistant !== (item.assistantUserId?.toLowerCase() ?? null)
          );
        });
        if (assignmentsChanged && actor.role !== "head_technician") {
          await connection.rollback();
          return NextResponse.json({ error: "เฉพาะ Head Technician เท่านั้นที่มอบหมายงานช่างได้" }, { status: 403 });
        }
        if (assignmentsChanged) await requirePermission(actor.id, "jobs.assign_supervisor");

        if (!areValidItemAssignees(lockedAssignmentUsers, normalizedItems.map((item) => ({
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
              }, actor.id);
            }
            await connection.execute(
              `UPDATE install_job_items SET deleted_at=UTC_TIMESTAMP(3),deleted_by=?,
                deletion_source='item',deletion_batch_id=?,updated_by=? WHERE id=?`,
              [actor.id, deletionBatchId, actor.id, existingItem.id],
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
                [item.itemName, item.serialNumber, item.department, actor.id, itemId],
              );
            }
          } else {
            await connection.execute(
              `INSERT INTO install_job_items
               (id,job_id,item_name,serial_number,department,created_by,updated_by)
               VALUES (?,?,?,?,?,?,?)`,
              [itemId, jobId, item.itemName, item.serialNumber, item.department, actor.id, actor.id],
            );
          }
          await saveItemAssignment(connection, itemId, item.serialNumber, {
            mainAssigneeId: item.assignedUserId,
            assistantAssigneeId: item.assistantUserId,
          }, actor.id);
        }
        if (current.status === "done") {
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
        await writeAuditLog(connection, actor.id, "job.items_updated", "install_job", jobId, { itemCount: normalizedItems.length });
      }
      await writeAuditLog(connection, actor.id, "job.updated", "install_job", jobId, { changedFields: entries.map(([key]) => key).join(",") });
      await connection.commit();
      return NextResponse.json({ ok: true });
    } catch (error) {
      await connection.rollback();
      if (error && typeof error === "object" && "code" in error && error.code === "ER_DUP_ENTRY") {
        return NextResponse.json({ error: "เลขที่งานหรือ Serial Number ซ้ำกับข้อมูลเดิม" }, { status: 409 });
      }
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    return fail(error);
  }
}
