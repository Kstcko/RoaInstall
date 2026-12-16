// ไฟล์นี้ดึงรายการงานติดตั้งจากฐานข้อมูล และสร้างงานใหม่
// แล้วส่งข้อมูลกลับไปให้หน้าเว็บเอาไปแสดง
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { ASSIGNABLE_ROLE_CODES, requirePermission } from "@/lib/permissions";
import { isIsoDate, readJsonObject } from "@/lib/request";
import { writeAuditLog } from "@/lib/audit";
import { validateCsrfToken } from "@/lib/csrf";
import { saveItemAssignment, validateItemAssignees } from "@/lib/item-assignments";

const PAGE_SIZE = 50;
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

export async function GET(request: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    await requirePermission(user.id, "jobs.view");

    const url = new URL(request.url);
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
    const [jobs] = await db.execute(
      `SELECT j.id,j.job_number AS jobNumber,j.job_name AS jobName,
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
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    await requirePermission(user.id, "jobs.create");

    const body = await readJsonObject(request);
    if (!body) return NextResponse.json({ error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });

    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    const jobNumber = typeof body.jobNumber === "string" ? body.jobNumber.trim() : "";
    const jobName = typeof body.jobName === "string" ? body.jobName.trim() : null;
    // Schema requires a supervisor for every installation job.
    const supervisorId = typeof body.supervisorId === "string" ? body.supervisorId.trim() : "";
    const assistantId = typeof body.assistantId === "string" && body.assistantId ? body.assistantId : null;
    if (supervisorId && !["admin", "head_technician", "store"].includes(user.role)) {
      return NextResponse.json({ error: "ไม่มีสิทธิ์สร้าง SO ด้วยหัวหน้างานที่ระบุ" }, { status: 403 });
    }
    // การกำหนดผู้ช่วยยังใช้สิทธิ์ jobs.assign_supervisor ตามนโยบายเดิม
    if (assistantId) await requirePermission(user.id, "jobs.assign_supervisor");
    const createdDate = typeof body.createdDate === "string" ? body.createdDate : "";
    const deliveryDate = typeof body.deliveryDate === "string" ? body.deliveryDate : "";
    const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (
      !jobNumber || jobNumber.length > 100 || (jobName !== null && jobName.length > 255) ||
      !supervisorId || !idPattern.test(supervisorId) || (assistantId && !idPattern.test(assistantId)) ||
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
      const assignedUserId = typeof item.assignedUserId === "string" && item.assignedUserId ? item.assignedUserId : null;
      const assistantUserId = typeof item.assistantUserId === "string" && item.assistantUserId ? item.assistantUserId : null;
      if (!itemName || itemName.length > 255 || !serialNumber || serialNumber.length > 100 || department.length > 160 ||
          (assignedUserId && !idPattern.test(assignedUserId)) || (assistantUserId && !idPattern.test(assistantUserId)) ||
          (assistantUserId && !assignedUserId)) return null;
      return { itemName, serialNumber, department: department || null, assignedUserId, assistantUserId };
    });
    if (items.some((item) => item === null)) return NextResponse.json({ error: "กรุณาตรวจชื่ออุปกรณ์ Serial Number และแผนก" }, { status: 400 });
    const validItems = items as { itemName: string; serialNumber: string; department: string | null; assignedUserId: string | null; assistantUserId: string | null }[];
    if (validItems.some((item) => item.assignedUserId)) await requirePermission(user.id, "jobs.assign_supervisor");
    const serials = validItems.map((item) => item.serialNumber?.toLowerCase()).filter((value): value is string => Boolean(value));
    if (new Set(serials).size !== serials.length) return NextResponse.json({ error: "Serial Number ซ้ำกันในงานเดียวกัน" }, { status: 400 });

    const db = getDatabase();
    const [supervisors] = await db.execute(
        `SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id
         WHERE u.id=? AND u.is_active=1 AND u.suspended_at IS NULL AND u.deleted_at IS NULL
           AND r.is_active=1 AND r.code='head_technician'`,
        [supervisorId],
      );
    if (!Array.isArray(supervisors) || supervisors.length !== 1) {
      return NextResponse.json({ error: "เลือกหัวหน้าช่างที่ใช้งานได้" }, { status: 400 });
    }
    let assistantName: string | null = null;
    if (assistantId) {
      const [assistants] = await db.execute(
        `SELECT u.display_name AS displayName FROM users u JOIN roles r ON r.id=u.role_id
         WHERE u.id=? AND u.is_active=1 AND u.suspended_at IS NULL AND u.deleted_at IS NULL
           AND r.is_active=1 AND r.code IN (?,?)`,
        [assistantId, ...ASSIGNABLE_ROLE_CODES],
      );
      if (!Array.isArray(assistants) || assistants.length !== 1) {
        return NextResponse.json({ error: "ไม่พบผู้ช่วยติดตั้งที่ใช้งานได้" }, { status: 400 });
      }
      assistantName = (assistants as { displayName: string }[])[0].displayName;
    }

    const id = randomUUID();
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      await connection.execute(
        `INSERT INTO install_jobs (id,job_number,job_name,supervisor_id,installation_assistant_name,job_created_date,delivery_date,status,created_by,updated_by)
         VALUES (?,?,?,?,?,?,?,'waiting',?,?)`,
        [id, jobNumber, jobName, supervisorId, assistantName, createdDate, deliveryDate, user.id, user.id],
      );
      const itemAssigneeIds = [...new Set(validItems.flatMap((item) => [item.assignedUserId, item.assistantUserId]).filter((value): value is string => Boolean(value)))];
      if (!(await validateItemAssignees(connection, itemAssigneeIds))) {
        await connection.rollback();
        return NextResponse.json({ error: "พบผู้รับผิดชอบอุปกรณ์ที่ไม่มีสิทธิ์หรือปิดใช้งานแล้ว" }, { status: 400 });
      }
      for (const item of validItems) {
        const itemId = randomUUID();
        await connection.execute(
          `INSERT INTO install_job_items
           (id,job_id,item_name,serial_number,department,assigned_user_id,created_by,updated_by)
           VALUES (?,?,?,?,?,?,?,?)`,
          [itemId, id, item.itemName, item.serialNumber, item.department, item.assignedUserId, user.id, user.id],
        );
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
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    return NextResponse.json({ id }, { status: 201 });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ER_DUP_ENTRY") {
      return NextResponse.json({ error: "เลขที่งานหรือ Serial Number ซ้ำกับข้อมูลเดิม" }, { status: 409 });
    }
    return apiError(error);
  }
}
