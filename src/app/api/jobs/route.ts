// ไฟล์นี้ดึงรายการงานติดตั้งจากฐานข้อมูล และสร้างงานใหม่
// แล้วส่งข้อมูลกลับไปให้หน้าเว็บเอาไปแสดง
import { randomUUID } from "node:crypto";
import type { PoolConnection } from "mysql2/promise";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { canAssignSupervisor, requirePermission } from "@/lib/permissions";
import { isIsoDate, readJsonObject } from "@/lib/request";
import { writeAuditLog } from "@/lib/audit";
import { validateCsrfToken } from "@/lib/csrf";
import {
  areValidItemAssignees,
  isActiveAssignmentUser,
  isAssignableAssistant,
  lockAssignmentUsersInOrder,
  saveItemAssignment,
} from "@/lib/item-assignments";
import { hasInstallJobCustomerNameColumn } from "@/lib/install-jobs-schema";

const PAGE_SIZE = 50;
const MAX_UNSIGNED_INT = 4_294_967_295;
const MAX_JOB_CREATION_RETRIES = 2;
const statuses = ["waiting", "progress", "done"] as const;
const sortColumns: Record<string, string> = {
  jobNumber: "j.job_number",
  jobName: "j.job_name",
  supervisor: "s.display_name",
  assistant: "j.installation_assistant_name",
  createdDate: "j.job_created_date",
  deliveryDate: "j.delivery_date",
  status: "j.status",
};

function apiError(error: unknown) {
  if (error instanceof Error && error.message === "FORBIDDEN") {
    return NextResponse.json({ error: "ไม่มีสิทธิ์ทำรายการ" }, { status: 403 });
  }
  return NextResponse.json({ error: "ไม่สามารถเชื่อมต่อฐานข้อมูลหรือทำรายการได้" }, { status: 503 });
}

function isDeadlockError(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; errno?: unknown };
  return candidate.code === "ER_LOCK_DEADLOCK" || Number(candidate.errno) === 1213;
}

type SequenceScope = { year: number; prefix: string; id: string };
type SequenceExecutor = Pick<PoolConnection, "execute">;

function getCurrentSoSequence(now = new Date()): SequenceScope {
  const gregorianYear = Number(new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
  }).format(now));
  const buddhistYear = gregorianYear + 543;
  const suffix = String(buddhistYear).slice(-2);
  return {
    year: gregorianYear,
    prefix: `SO${suffix}-`,
    id: `70000000-0000-4000-8000-${String(gregorianYear).padStart(12, "0")}`,
  };
}

async function getSequenceState(executor: SequenceExecutor, scope: SequenceScope) {
  const [existingSequences] = await executor.execute(
    `SELECT id,sequence_year AS sequenceYear,prefix,last_number AS lastNumber
     FROM job_sequences
     WHERE sequence_year=? AND prefix=?
     ORDER BY id
     LIMIT 2`,
    [scope.year, scope.prefix],
  );
  const rows = existingSequences as {
    id: string;
    sequenceYear: number;
    prefix: string;
    lastNumber: number | string;
  }[];
  if (rows.length > 1) throw new Error("SO_SEQUENCE_DUPLICATE_ROWS");

  return rows[0] || null;
}

async function getHighestSavedSequenceNumber(
  executor: SequenceExecutor,
  prefix: string,
  lockRows = false,
): Promise<number> {
  const [savedNumbers] = await executor.execute(
    `SELECT job_number AS jobNumber FROM install_jobs WHERE job_number LIKE ?${lockRows ? " FOR UPDATE" : ""}`,
    [`${prefix}%`],
  );
  const pattern = new RegExp(`^${prefix}(\\d{3,})$`);
  let highest = 0;
  for (const row of savedNumbers as { jobNumber: string }[]) {
    if (typeof row.jobNumber !== "string") continue;
    const match = pattern.exec(row.jobNumber);
    if (!match) continue;
    const value = Number(match[1]);
    if (!Number.isSafeInteger(value)) throw new Error("SO_SEQUENCE_EXHAUSTED");
    highest = Math.max(highest, value);
  }
  return highest;
}

async function getNextJobNumber(executor: SequenceExecutor, scope = getCurrentSoSequence()): Promise<string> {
  const highestSavedNumber = await getHighestSavedSequenceNumber(executor, scope.prefix);
  const nextNumber = highestSavedNumber + 1;
  if (!Number.isSafeInteger(nextNumber) || nextNumber < 1 || nextNumber > MAX_UNSIGNED_INT) {
    throw new Error("SO_SEQUENCE_EXHAUSTED");
  }
  return `${scope.prefix}${String(nextNumber).padStart(3, "0")}`;
}

async function lockSoSequence(connection: PoolConnection, scope = getCurrentSoSequence()) {
  const existingSequence = await getSequenceState(connection, scope);
  const sequenceId = existingSequence?.id || scope.id;
  if (!existingSequence) {
    await connection.execute(
      `INSERT IGNORE INTO job_sequences (id,sequence_year,prefix,last_number)
       VALUES (?,?,?,0)`,
      [sequenceId, scope.year, scope.prefix],
    );
  }

  const [sequenceRows] = await connection.execute(
    `SELECT id,sequence_year AS sequenceYear,prefix,last_number AS lastNumber
     FROM job_sequences WHERE id=? FOR UPDATE`,
    [sequenceId],
  );
  const sequence = (sequenceRows as {
    id: string;
    sequenceYear: number;
    prefix: string;
    lastNumber: number | string;
  }[])[0];
  if (!sequence || Number(sequence.sequenceYear) !== scope.year || sequence.prefix !== scope.prefix) {
    throw new Error("SO_SEQUENCE_ROW_INVALID");
  }
  return sequence;
}

async function allocateJobNumber(connection: PoolConnection, scope = getCurrentSoSequence()): Promise<string> {
  const sequence = await lockSoSequence(connection, scope);
  const highestSavedNumber = await getHighestSavedSequenceNumber(connection, scope.prefix, true);
  let nextNumber = highestSavedNumber + 1;
  if (!Number.isSafeInteger(nextNumber) || nextNumber < 1 || nextNumber > MAX_UNSIGNED_INT) {
    throw new Error("SO_SEQUENCE_EXHAUSTED");
  }

  let jobNumber = "";
  while (true) {
    jobNumber = `${scope.prefix}${String(nextNumber).padStart(3, "0")}`;
    const [existingJobs] = await connection.execute(
      "SELECT id FROM install_jobs WHERE job_number=? LIMIT 1 FOR UPDATE",
      [jobNumber],
    );
    if (!(existingJobs as { id: string }[]).length) break;
    if (nextNumber === MAX_UNSIGNED_INT) throw new Error("SO_SEQUENCE_EXHAUSTED");
    nextNumber += 1;
  }

  await connection.execute(
    "UPDATE job_sequences SET last_number=? WHERE id=?",
    [nextNumber, sequence.id],
  );
  return jobNumber;
}

export async function GET(request: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    const url = new URL(request.url);
    if (url.searchParams.get("nextNumber") === "1") {
      await requirePermission(user.id, "jobs.create");
      const jobNumber = await getNextJobNumber(getDatabase());
      return NextResponse.json({ jobNumber });
    }

    await requirePermission(user.id, "jobs.view");
    const query = (url.searchParams.get("q") || "").trim().slice(0, 120);
    const requestedStatus = url.searchParams.get("status");
    const status = statuses.find((item) => item === requestedStatus);
    if (requestedStatus && !status) return NextResponse.json({ error: "สถานะไม่ถูกต้อง" }, { status: 400 });
    const requestedSort = url.searchParams.get("sort") || "deliveryDate";
    const sortColumn = sortColumns[requestedSort];
    const direction = url.searchParams.get("order") === "desc" ? "DESC" : "ASC";
    if (!sortColumn) return NextResponse.json({ error: "ฟิลด์เรียงลำดับไม่ถูกต้อง" }, { status: 400 });
    const includeTrash = url.searchParams.get("trash") === "1";
    if (includeTrash) await requirePermission(user.id, "trash.view");

    const baseConditions = [includeTrash ? "j.deleted_at IS NOT NULL" : "j.deleted_at IS NULL"];
    const baseValues: string[] = [];
    if (query) {
      baseConditions.push("(j.job_number LIKE ? OR j.job_name LIKE ?)");
      baseValues.push(`%${query}%`, `%${query}%`);
    }
    const conditions = [...baseConditions];
    const values: (string | number)[] = [...baseValues];
    if (status) {
      conditions.push("j.status=?");
      values.push(status);
    }

    const requestedPage = Number(url.searchParams.get("page") || "1");
    if (!Number.isSafeInteger(requestedPage) || requestedPage < 1) {
      return NextResponse.json({ error: "หมายเลขหน้าไม่ถูกต้อง" }, { status: 400 });
    }

    const db = getDatabase();
    const [[countRows], [statusRows]] = await Promise.all([
      db.execute(`SELECT COUNT(*) AS total FROM install_jobs j WHERE ${conditions.join(" AND ")}`, values),
      db.execute(`SELECT j.status,COUNT(*) AS total FROM install_jobs j WHERE ${baseConditions.join(" AND ")} GROUP BY j.status`, baseValues),
    ]);
    const total = Number((countRows as { total: number }[])[0]?.total ?? 0);
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const page = Math.min(requestedPage, totalPages);
    const offset = (page - 1) * PAGE_SIZE;
    const hasCustomerName = await hasInstallJobCustomerNameColumn();
    const customerNameColumn = hasCustomerName ? "j.customer_name AS customerName" : "NULL AS customerName";
    const [jobs] = await db.execute(
      `SELECT j.id,j.created_by AS createdById,j.job_number AS jobNumber,j.job_name AS jobName,
        ${customerNameColumn},
        j.supervisor_id AS supervisorId,j.installation_assistant_name AS assistant,
        s.display_name AS supervisor,
        c.display_name AS creator,
        j.job_created_date AS createdDate,j.delivery_date AS deliveryDate,j.status,j.deleted_at AS deletedAt,
        (j.deleted_at IS NOT NULL AND j.deleted_at<=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 30 DAY)) AS permanentDeleteAllowed,
        GREATEST(0,CEIL(TIMESTAMPDIFF(SECOND,UTC_TIMESTAMP(3),DATE_ADD(j.deleted_at,INTERVAL 30 DAY))/86400)) AS daysRemaining
       FROM install_jobs j LEFT JOIN users s ON s.id=j.supervisor_id
       LEFT JOIN users c ON c.id=j.created_by
       WHERE ${conditions.join(" AND ")} ORDER BY ${sortColumn} ${direction},j.created_at DESC,j.id ASC
       LIMIT ${PAGE_SIZE} OFFSET ${offset}`,
       values,
    );
    const statusCounts = Object.fromEntries(statuses.map((item) => [item, 0])) as Record<(typeof statuses)[number], number>;
    for (const row of statusRows as { status: (typeof statuses)[number]; total: number }[]) {
      statusCounts[row.status] = Number(row.total);
    }

    // ดึงรายการอุปกรณ์ (items) ของงานเฉพาะหน้านี้มาแนบกับงานแต่ละรายการ
    // เพื่อให้หน้าเว็บแสดง Serial Number, ชื่ออุปกรณ์ และแผนกได้จากข้อมูลจริง
    const jobRows = jobs as Record<string, unknown>[];
    const jobIds = jobRows.map((job) => String(job.id));
    const itemsByJob = new Map<string, Record<string, unknown>[]>();
    if (jobIds.length) {
      const [itemRows] = await db.execute(
        `SELECT i.id,i.job_id AS jobId,i.item_name AS itemName,i.serial_number AS serialNumber,i.status,
          i.department,COALESCE(ia.main_assignee_id,i.assigned_user_id) AS assignedUserId,
          ia.assistant_assignee_id AS assistantUserId,main.display_name AS assignedUser,
          assistant.display_name AS assistant
         FROM install_job_items i
         JOIN install_jobs j ON j.id=i.job_id
         LEFT JOIN item_assignments ia ON ia.item_id=i.id
         LEFT JOIN users main ON main.id=COALESCE(ia.main_assignee_id,i.assigned_user_id)
         LEFT JOIN users assistant ON assistant.id=ia.assistant_assignee_id
         WHERE i.deleted_at IS NULL AND i.job_id IN (${jobIds.map(() => "?").join(",")})
         ORDER BY i.created_at,i.id`,
        jobIds,
      );
      for (const item of itemRows as Record<string, unknown>[]) {
        const key = String(item.jobId);
        if (!itemsByJob.has(key)) itemsByJob.set(key, []);
        itemsByJob.get(key)!.push({
          id: item.id,
          itemName: item.itemName,
          serialNumber: item.serialNumber,
          status: item.status,
          department: item.department,
          assignedUserId: item.assignedUserId,
          assistantUserId: item.assistantUserId,
          assignedUser: item.assignedUser,
          assistant: item.assistant,
        });
      }
    }
    for (const job of jobRows) {
      job.items = itemsByJob.get(String(job.id)) || [];
    }

    return NextResponse.json({
      jobs,
      page,
      pageSize: PAGE_SIZE,
      total,
      totalPages,
      statusCounts,
    });
  } catch (error) {
    const detail = error instanceof Error
      ? error as Error & {
          code?: string;
          errno?: number;
          sqlState?: string;
        }
      : undefined;

    console.error("[api/jobs][GET]", {
      name: detail?.name ?? "UnknownError",
      code: detail?.code ?? null,
      errno: detail?.errno ?? null,
      sqlState: detail?.sqlState ?? null,
    });

    return apiError(error);
  }
}

export async function POST(request: Request) {
  let duplicateEntity: "SO" | "Serial Number" | null = null;
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    await requirePermission(user.id, "jobs.create");

    const body = await readJsonObject(request);
    if (!body) return NextResponse.json({ error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });

    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    const jobName = typeof body.jobName === "string" ? body.jobName.trim() : null;
    const requestedJobNumber = body.jobNumber === undefined || body.jobNumber === null
      ? null
      : typeof body.jobNumber === "string" ? body.jobNumber.trim() : "";
    const customerName = body.customerName === undefined || body.customerName === null
      ? null
      : typeof body.customerName === "string" ? body.customerName.trim() || null : "";
    const assistantId = typeof body.assistantId === "string" && body.assistantId
      ? body.assistantId.toLowerCase()
      : null;
    const createdDate = typeof body.createdDate === "string" ? body.createdDate : "";
    const requestedDeliveryDate = typeof body.deliveryDate === "string" ? body.deliveryDate : "";
    const deliveryDate = requestedDeliveryDate || createdDate;
    const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (
      (jobName !== null && jobName.length > 255) ||
      (requestedJobNumber !== null && (!requestedJobNumber || requestedJobNumber.length > 100)) ||
      (customerName !== null && customerName.length > 255) ||
      (typeof customerName === "string" && !customerName) ||
      (assistantId && !idPattern.test(assistantId)) ||
      !isIsoDate(createdDate) || !isIsoDate(deliveryDate) || deliveryDate < createdDate
    ) {
      return NextResponse.json({ error: "กรุณาตรวจสอบข้อมูลและวันที่" }, { status: 400 });
    }
    const rawItems = body.items === undefined ? [] : Array.isArray(body.items) ? body.items : null;
    if (!rawItems || rawItems.length > 100) return NextResponse.json({ error: "รายการอุปกรณ์ไม่ถูกต้อง" }, { status: 400 });
    const items = rawItems.map((value) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return null;
      const item = value as Record<string, unknown>;
      const itemName = typeof item.itemName === "string" ? item.itemName.trim() : "";
      const serialNumber = typeof item.serialNumber === "string" ? item.serialNumber.trim() : "";
      const department = typeof item.department === "string" ? item.department.trim() : "";
      const assignedUserId = typeof item.assignedUserId === "string" && item.assignedUserId
        ? item.assignedUserId.toLowerCase()
        : null;
      const assistantUserId = typeof item.assistantUserId === "string" && item.assistantUserId
        ? item.assistantUserId.toLowerCase()
        : null;
      if (!itemName || itemName.length > 255 || !serialNumber || serialNumber.length > 100 || department.length > 160 ||
          (assignedUserId && !idPattern.test(assignedUserId)) || (assistantUserId && !idPattern.test(assistantUserId)) ||
          (assistantUserId && !assignedUserId)) return null;
      return { itemName, serialNumber, department: department || null, assignedUserId, assistantUserId };
    });
    if (items.some((item) => item === null)) return NextResponse.json({ error: "กรุณาตรวจชื่ออุปกรณ์ Serial Number และแผนก" }, { status: 400 });
    const validItems = items as { itemName: string; serialNumber: string; department: string | null; assignedUserId: string | null; assistantUserId: string | null }[];
    const requestedItemAssignment = validItems.some((item) => item.assignedUserId || item.assistantUserId);
    const canAssign = canAssignSupervisor(user.role);
    if (!canAssign && (assistantId || requestedItemAssignment)) {
      return NextResponse.json({ error: "ไม่มีสิทธิ์มอบหมายงานช่าง" }, { status: 403 });
    }
    if (canAssign && (assistantId || requestedItemAssignment)) {
      await requirePermission(user.id, "jobs.assign_supervisor");
    }
    const serials = validItems.map((item) => item.serialNumber?.toLowerCase()).filter((value): value is string => Boolean(value));
    if (new Set(serials).size !== serials.length) return NextResponse.json({ error: "Serial Number ซ้ำกันในงานเดียวกัน" }, { status: 400 });

    const hasCustomerName = await hasInstallJobCustomerNameColumn();
    if (customerName && !hasCustomerName) {
      return NextResponse.json(
        { error: "ยังไม่สามารถบันทึกชื่อลูกค้าได้ เนื่องจาก Schema ฐานข้อมูลยังไม่พร้อม" },
        { status: 503 },
      );
    }

    const db = getDatabase();
    const id = randomUUID();
    let assistantName: string | null = null;
    for (let attempt = 0; attempt <= MAX_JOB_CREATION_RETRIES; attempt += 1) {
      const connection = await db.getConnection();
      let transactionStarted = false;
      let commitAttempted = false;
      try {
        await connection.beginTransaction();
        transactionStarted = true;

        let supervisorId: string;
        if (user.role === "head_technician") {
          supervisorId = user.id.toLowerCase();
        } else {
          const [candidates] = await connection.execute(
            `SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id
             WHERE u.is_active=1 AND u.suspended_at IS NULL AND u.deleted_at IS NULL
               AND r.is_active=1 AND r.code='head_technician'
             ORDER BY u.id LIMIT 1`,
          );
          supervisorId = (candidates as { id: string }[])[0]?.id.toLowerCase() ?? "";
        }
        if (!supervisorId) {
          await connection.rollback();
          transactionStarted = false;
          return NextResponse.json({ error: "ไม่พบหัวหน้าช่างที่ใช้งานได้สำหรับสร้าง SO" }, { status: 409 });
        }

        const itemAssigneeIds = validItems.flatMap((item) =>
          [item.assignedUserId, item.assistantUserId].filter((value): value is string => Boolean(value)));
        const lockedUsers = await lockAssignmentUsersInOrder(connection, [
          supervisorId,
          ...(assistantId ? [assistantId] : []),
          ...itemAssigneeIds,
        ]);
        const supervisor = lockedUsers.get(supervisorId);
        if (!isActiveAssignmentUser(supervisor) || supervisor.roleCode !== "head_technician") {
          await connection.rollback();
          transactionStarted = false;
          if (attempt < MAX_JOB_CREATION_RETRIES) continue;
          return NextResponse.json({ error: "ไม่พบหัวหน้าช่างที่ใช้งานได้สำหรับสร้าง SO" }, { status: 409 });
        }

        if (assistantId) {
          const assistant = lockedUsers.get(assistantId);
          if (!isAssignableAssistant(assistant)) {
            await connection.rollback();
            transactionStarted = false;
            return NextResponse.json({ error: "ไม่พบผู้ช่วยติดตั้งที่ใช้งานได้" }, { status: 400 });
          }
          assistantName = assistant.displayName;
        }
        if (!areValidItemAssignees(lockedUsers, validItems.map((item) => ({
          mainAssigneeId: item.assignedUserId,
          assistantAssigneeId: item.assistantUserId,
        })))) {
          await connection.rollback();
          transactionStarted = false;
          return NextResponse.json({ error: "พบผู้รับผิดชอบอุปกรณ์ที่ไม่มีสิทธิ์หรือปิดใช้งานแล้ว" }, { status: 400 });
        }

        const sequenceScope = getCurrentSoSequence();
        let jobNumber: string;
        if (requestedJobNumber) {
          await lockSoSequence(connection, sequenceScope);
          const [existingJobs] = await connection.execute(
            "SELECT id FROM install_jobs WHERE job_number=? LIMIT 1 FOR UPDATE",
            [requestedJobNumber],
          );
          if ((existingJobs as { id: string }[]).length) {
            await connection.rollback();
            transactionStarted = false;
            return NextResponse.json({ error: "เลข SO ซ้ำกับข้อมูลเดิม" }, { status: 409 });
          }
          jobNumber = requestedJobNumber;
        } else {
          jobNumber = await allocateJobNumber(connection, sequenceScope);
        }
        duplicateEntity = "SO";
        if (hasCustomerName) {
          await connection.execute(
            `INSERT INTO install_jobs (id,job_number,job_name,customer_name,supervisor_id,installation_assistant_name,job_created_date,delivery_date,status,created_by,updated_by)
             VALUES (?,?,?,?,?,?,?,?,'waiting',?,?)`,
            [id, jobNumber, jobName, customerName, supervisorId, assistantName, createdDate, deliveryDate, user.id, user.id],
          );
        } else {
          await connection.execute(
            `INSERT INTO install_jobs (id,job_number,job_name,supervisor_id,installation_assistant_name,job_created_date,delivery_date,status,created_by,updated_by)
             VALUES (?,?,?,?,?,?,?,'waiting',?,?)`,
            [id, jobNumber, jobName, supervisorId, assistantName, createdDate, deliveryDate, user.id, user.id],
          );
        }
        duplicateEntity = null;
        for (const item of validItems) {
          const itemId = randomUUID();
          duplicateEntity = "Serial Number";
          await connection.execute(
            `INSERT INTO install_job_items
             (id,job_id,item_name,serial_number,department,assigned_user_id,created_by,updated_by)
             VALUES (?,?,?,?,?,?,?,?)`,
            [itemId, id, item.itemName, item.serialNumber, item.department, item.assignedUserId, user.id, user.id],
          );
          duplicateEntity = null;
          if (item.assignedUserId) {
            await saveItemAssignment(connection, itemId, item.serialNumber, {
              mainAssigneeId: item.assignedUserId,
              assistantAssigneeId: item.assistantUserId,
            }, user.id);
          }
        }
        await connection.execute(
          "INSERT INTO job_status_logs (id,job_id,old_status,new_status,changed_by,job_number_snapshot) VALUES (?,?,NULL,'waiting',?,?)",
          [randomUUID(), id, user.id, jobNumber],
        );
        const recipients = [...new Set([
          supervisorId,
          ...validItems.flatMap((item) => [item.assignedUserId, item.assistantUserId]),
        ].filter((recipient): recipient is string => Boolean(recipient) && recipient !== user.id))];
        for (const recipient of recipients) {
          await connection.execute(
            `INSERT INTO user_notifications
             (id,user_id,notification_type,title,message,reference_type,reference_id)
             VALUES (?,?,'job_assigned',?,?,?,?)`,
            [randomUUID(), recipient, "มีงานติดตั้งใหม่", `งาน ${jobNumber} ถูกมอบหมายให้คุณ`, "install_job", id],
          );
        }
        await writeAuditLog(connection, user.id, "job.created", "install_job", id, { jobNumber, itemCount: validItems.length });
        commitAttempted = true;
        await connection.commit();
        transactionStarted = false;
        return NextResponse.json({ id, jobNumber }, { status: 201 });
      } catch (error) {
        if (transactionStarted) await connection.rollback();
        if (!commitAttempted && attempt < MAX_JOB_CREATION_RETRIES && isDeadlockError(error)) {
          continue;
        }
        throw error;
      } finally {
        connection.release();
      }
    }
    throw new Error("JOB_CREATION_RETRIES_EXHAUSTED");
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ER_DUP_ENTRY") {
      return NextResponse.json(
        { error: duplicateEntity === "SO" ? "เลข SO ซ้ำกับข้อมูลเดิม" : duplicateEntity === "Serial Number" ? "Serial Number ซ้ำกับข้อมูลเดิม" : "ข้อมูลซ้ำกับรายการเดิม" },
        { status: 409 },
      );
    }
    return apiError(error);
  }
}
