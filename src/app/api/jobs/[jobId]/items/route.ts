// ไฟล์นี้จัดการรายการอุปกรณ์ในงานติดตั้ง เช่น เพิ่ม แก้ หรือลบรายการ
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { readJsonObject } from "@/lib/request";
import { writeAuditLog } from "@/lib/audit";
import { validateCsrfToken } from "@/lib/csrf";

type Context = { params: Promise<{ jobId: string }> };
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(_request: Request, context: Context) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    await requirePermission(user.id, "jobs.view");
    const { jobId } = await context.params;
    if (!uuidPattern.test(jobId)) return NextResponse.json({ error: "รหัสงานไม่ถูกต้อง" }, { status: 400 });
    const [rows] = await getDatabase().execute(
      `SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber,
        i.department,i.assigned_user_id AS assignedUserId,u.display_name AS assignedUser
       FROM install_job_items i LEFT JOIN users u ON u.id=i.assigned_user_id
       JOIN install_jobs j ON j.id=i.job_id
       WHERE i.job_id=? AND j.deleted_at IS NULL ORDER BY i.created_at,i.id`,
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
    await requirePermission(user.id, "jobs.update");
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
      if (!itemName || itemName.length > 255 || serialNumber.length > 160 || department.length > 160 || (assignedUserId && !uuidPattern.test(assignedUserId))) return null;
      const id = typeof item.id === "string" && item.id ? item.id.toLowerCase() : null;
      if (id && !uuidPattern.test(id)) return null;
      return { id, itemName, serialNumber: serialNumber || null, department: department || null, assignedUserId };
    });
    if (items.some((item) => item === null)) return NextResponse.json({ error: "กรุณาตรวจชื่ออุปกรณ์ Serial Number และแผนก" }, { status: 400 });
    const normalizedItems = items as { id: string | null; itemName: string; serialNumber: string | null; department: string | null; assignedUserId: string | null }[];
    const itemIds = normalizedItems.map((item) => item.id?.toLowerCase()).filter((id): id is string => Boolean(id));
    if (new Set(itemIds).size !== itemIds.length) {
      return NextResponse.json({ error: "รหัสรายการอุปกรณ์ซ้ำกัน" }, { status: 400 });
    }
    const serials = normalizedItems.map((item) => item.serialNumber?.toLowerCase()).filter((value): value is string => Boolean(value));
    if (new Set(serials).size !== serials.length) return NextResponse.json({ error: "Serial Number ซ้ำกันในงานเดียวกัน" }, { status: 400 });

    connection = await getDatabase().getConnection();
    await connection.beginTransaction();
    const [jobRows] = await connection.execute("SELECT id FROM install_jobs WHERE id=? AND deleted_at IS NULL FOR UPDATE", [jobId]);
    if (!(jobRows as { id: string }[]).length) {
      await connection.rollback();
      return NextResponse.json({ error: "ไม่พบงาน" }, { status: 404 });
    }
    const [existingRows] = await connection.execute("SELECT id,assigned_user_id AS assignedUserId FROM install_job_items WHERE job_id=? FOR UPDATE", [jobId]);
    const existing = existingRows as { id: string; assignedUserId: string | null }[];
    const existingMap = new Map(existing.map((item) => [item.id.toLowerCase(), item.assignedUserId?.toLowerCase() ?? null]));
    if (normalizedItems.some((item) => item.id && !existingMap.has(item.id))) {
      await connection.rollback();
      return NextResponse.json({ error: "พบรายการอุปกรณ์ที่ไม่ได้อยู่ในงานนี้" }, { status: 400 });
    }
    const nextMap = new Map(normalizedItems.filter((item) => item.id).map((item) => [item.id!.toLowerCase(), item.assignedUserId?.toLowerCase() ?? null]));
    const assignmentsChanged = existing.some((item) => { const id = item.id.toLowerCase(); return !nextMap.has(id) || (nextMap.get(id) || null) !== (item.assignedUserId?.toLowerCase() || null); }) || normalizedItems.some((item) => !item.id && Boolean(item.assignedUserId));
    if (assignmentsChanged) await requirePermission(user.id, "jobs.assign_supervisor");
    const assigneeIds = [...new Set(normalizedItems.map((item) => item.assignedUserId).filter((value): value is string => Boolean(value)))];
    if (assigneeIds.length) {
      const [people] = await connection.execute(
        `SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id WHERE u.is_active=1 AND r.is_active=1 AND u.id IN (${assigneeIds.map(() => "?").join(",")})`,
        assigneeIds,
      );
      if ((people as { id: string }[]).length !== assigneeIds.length) {
        await connection.rollback();
        return NextResponse.json({ error: "พบผู้รับผิดชอบที่ไม่มีสิทธิ์หรือปิดใช้งานแล้ว" }, { status: 400 });
      }
    }
    await connection.execute("DELETE FROM install_job_items WHERE job_id=?", [jobId]);
    for (const item of normalizedItems) {
      await connection.execute(
        `INSERT INTO install_job_items (id,job_id,item_name,serial_number,department,assigned_user_id)
         VALUES (?,?,?,?,?,?)`,
        [item.id || randomUUID(), jobId, item.itemName, item.serialNumber, item.department, item.assignedUserId],
      );
    }
    await writeAuditLog(connection, user.id, "job.items_updated", "install_job", jobId, { itemCount: normalizedItems.length });
    await connection.commit();
    return NextResponse.json({ ok: true, count: normalizedItems.length });
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch { /* The connection may already be closed. */ }
    }
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์แก้รายการอุปกรณ์" : "บันทึกรายการอุปกรณ์ไม่สำเร็จ" }, { status });
  } finally {
    connection?.release();
  }
}
