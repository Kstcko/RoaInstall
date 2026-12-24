import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    if (!["admin", "head_technician", "technician", "intern"].includes(user.role)) {
      return NextResponse.json({ error: "Role นี้ไม่มีสิทธิ์รายงาน" }, { status: 403 });
    }
    await requirePermission(user.id, "jobs.view");

    const db = getDatabase();
    const scope = ["admin", "head_technician", "technician"].includes(user.role)
      ? ""
      : user.role === "intern"
        ? "AND i.status='done' AND ia.assistant_assignee_id=?"
        : "";
    const scopeValues = ["admin", "head_technician", "technician"].includes(user.role)
      ? []
      : user.role === "intern" ? [user.id] : [user.id, user.id, user.id, user.id];
    const [eligibleItems] = await db.execute(
      `SELECT i.id AS itemId,j.id AS jobId,j.job_number AS jobNumber,j.job_name AS jobName,
        i.serial_number AS serialNumber,i.item_name AS itemName,j.supervisor_id AS supervisorId,
        supervisor.display_name AS supervisor,
        rs.id AS reportSessionId,rs.form_url AS formUrl,rs.status AS reportStatus
       FROM install_job_items i JOIN install_jobs j ON j.id=i.job_id
       LEFT JOIN item_assignments ia ON ia.item_id=i.id
       LEFT JOIN users supervisor ON supervisor.id=j.supervisor_id
       LEFT JOIN report_sessions rs ON rs.item_id=i.id
       WHERE i.deleted_at IS NULL AND j.deleted_at IS NULL
         AND i.status='done'
         AND (rs.id IS NULL OR rs.status='pending') ${scope}
       ORDER BY j.updated_at DESC,i.serial_number ASC LIMIT 200`,
      scopeValues,
    );
    return NextResponse.json({ eligibleItems });
  } catch (error) {
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json(
      { error: status === 403 ? "ไม่มีสิทธิ์ดูรายการ Report" : "ไม่สามารถโหลดรายการ S/N ได้" },
      { status },
    );
  }
}
