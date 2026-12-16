// ไฟล์นี้ดึงสรุปงานและรายการสำหรับหน้ารายงาน (กรองตามวันที่และสถานะได้)
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import {
  hasPermission,
  requirePermission,
} from "@/lib/permissions";
import { isIsoDate } from "@/lib/request";

export async function GET(request: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    await requirePermission(user.id, "jobs.view");
    const url = new URL(request.url);
    const from = url.searchParams.get("from") || "";
    const to = url.searchParams.get("to") || "";
    const status = url.searchParams.get("status") || "";
    const technicianId = url.searchParams.get("technician") || "";
    const department = (url.searchParams.get("department") || "").trim().slice(0, 160);
    const validStatuses = new Set(["waiting", "progress", "done"]);
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if ((from && !isIsoDate(from)) || (to && !isIsoDate(to)) || (from && to && from > to) || (status && !validStatuses.has(status)) || (technicianId && !uuidPattern.test(technicianId))) {
      return NextResponse.json({ error: "ตัวกรองรายงานไม่ถูกต้อง" }, { status: 400 });
    }
    if (user.role === "technician" && technicianId && technicianId !== user.id) {
      return NextResponse.json({ error: "ดูรายงานได้เฉพาะงานที่มอบหมายให้บัญชีของคุณ" }, { status: 403 });
    }

    const conditions = ["j.deleted_at IS NULL"];
    const values: string[] = [];
    if (from) { conditions.push("j.job_created_date>=?"); values.push(from); }
    if (to) { conditions.push("j.job_created_date<=?"); values.push(to); }
    if (status) { conditions.push("j.status=?"); values.push(status); }
    if (technicianId) {
      conditions.push(`(j.supervisor_id=? OR EXISTS (
        SELECT 1 FROM install_job_items scoped_item
        LEFT JOIN item_assignments scoped_assignment ON scoped_assignment.item_id=scoped_item.id
        WHERE scoped_item.job_id=j.id AND scoped_item.deleted_at IS NULL
          AND (COALESCE(scoped_assignment.main_assignee_id,scoped_item.assigned_user_id)=?
            OR scoped_assignment.assistant_assignee_id=?)
      ))`);
      values.push(technicianId, technicianId, technicianId);
    }
    if (department) {
      conditions.push("EXISTS (SELECT 1 FROM install_job_items di WHERE di.job_id=j.id AND di.deleted_at IS NULL AND di.department=?)");
      values.push(department);
    }

    const db = getDatabase();
    const technicianQuery = user.role === "technician"
      ? db.execute(
          `SELECT u.id,u.display_name AS displayName
           FROM users u JOIN roles r ON r.id=u.role_id
           WHERE u.id=? AND u.is_active=1 AND r.is_active=1`,
          [user.id],
        )
      : db.execute("SELECT DISTINCT u.id,u.display_name AS displayName FROM users u JOIN roles r ON r.id=u.role_id WHERE u.is_active=1 AND r.is_active=1 ORDER BY u.display_name");
    const departmentQuery = db.execute(
      "SELECT DISTINCT department FROM install_job_items WHERE deleted_at IS NULL AND department IS NOT NULL AND department<>'' ORDER BY department",
    );
    const [[rows], [jobRows], [technicians], [departments]] = await Promise.all([
      db.execute(
        `SELECT COUNT(*) AS total,
          SUM(j.status='waiting') AS waiting,
          SUM(j.status='progress') AS progress,
          SUM(j.status='done') AS done,
          SUM(j.delivery_date<UTC_DATE() AND j.status<>'done') AS overdue
         FROM install_jobs j WHERE ${conditions.join(" AND ")}`,
        values,
      ),
      db.execute(
        `SELECT j.id,j.job_number AS jobNumber,j.job_name AS jobName,
          s.display_name AS supervisor,j.installation_assistant_name AS assistant,
          j.job_created_date AS createdDate,j.delivery_date AS deliveryDate,j.status
         FROM install_jobs j
         LEFT JOIN users s ON s.id=j.supervisor_id
         WHERE ${conditions.join(" AND ")} ORDER BY j.job_created_date DESC,j.created_at DESC LIMIT 1000`,
        values,
      ),
      technicianQuery,
      departmentQuery,
    ]);
    const summary = (rows as Record<string, number | string | null>[])[0];
    const total = Number(summary.total || 0);
    const reportJobs = jobRows as { id: string; jobNumber: string; jobName: string | null; supervisor: string | null; assistant: string | null; createdDate: string; deliveryDate: string; status: string }[];
    const itemsByJob = new Map<string, { itemNames: string; serialNumbers: string; departments: string }>();
    if (reportJobs.length) {
      const [itemRows] = await db.execute(
        `SELECT job_id AS jobId,GROUP_CONCAT(item_name ORDER BY created_at SEPARATOR ', ') AS itemNames,
         GROUP_CONCAT(DISTINCT NULLIF(serial_number,'') ORDER BY serial_number SEPARATOR ', ') AS serialNumbers,
         GROUP_CONCAT(DISTINCT NULLIF(department,'') ORDER BY department SEPARATOR ', ') AS departments
        FROM install_job_items i
        JOIN install_jobs j ON j.id=i.job_id
        WHERE i.deleted_at IS NULL AND i.job_id IN (${reportJobs.map(() => "?").join(",")})
        GROUP BY job_id`,
        reportJobs.map((job) => job.id),
      );
      for (const row of itemRows as { jobId: string; itemNames: string | null; serialNumbers: string | null; departments: string | null }[]) {
        itemsByJob.set(row.jobId, { itemNames: row.itemNames || "", serialNumbers: row.serialNumbers || "", departments: row.departments || "" });
      }
    }
    let trashedCount = 0;
    if (await hasPermission(user.id, "trash.view")) {
      const [trashedRows] = await db.execute("SELECT COUNT(*) AS total FROM install_jobs WHERE deleted_at IS NOT NULL");
      trashedCount = Number((trashedRows as { total: number }[])[0]?.total || 0);
    }
    return NextResponse.json({
      summary: {
        total,
        waiting: Number(summary.waiting || 0),
        progress: Number(summary.progress || 0),
        done: Number(summary.done || 0),
        overdue: Number(summary.overdue || 0),
        trashed: trashedCount,
      },
      jobs: reportJobs.map((job) => ({ ...job, ...(itemsByJob.get(job.id) || { itemNames: "", serialNumbers: "", departments: "" }) })),
      total,
      truncated: total > 1000,
      technicians,
      departments: (departments as { department: string }[]).map((row) => row.department),
    });
  } catch (error) {
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์ดูรายงาน" : "ไม่สามารถโหลดรายงานได้" }, { status });
  }
}
