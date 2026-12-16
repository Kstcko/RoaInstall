import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { getActiveItemProgressScope, progressUuidPattern } from "@/lib/item-progress";

type RouteContext = { params: Promise<{ jobId: string; itemId: string }> };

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
      `SELECT id,progress_id AS progressId,item_id AS itemId,
        serial_number_snapshot AS serialNumberSnapshot,task_name_snapshot AS taskNameSnapshot,
        action,old_data AS oldData,new_data AS newData,changed_by AS changedBy,created_at AS createdAt
       FROM item_progress_logs
       WHERE item_id=?
       ORDER BY created_at DESC,id DESC`,
      [itemId],
    );
    return NextResponse.json({ history: rows });
  } catch (error) {
    const forbidden = error instanceof Error && error.message === "FORBIDDEN";
    return NextResponse.json(
      { error: forbidden ? "ไม่มีสิทธิ์ดูประวัติ Progress" : "ไม่สามารถโหลดประวัติ Progress ได้" },
      { status: forbidden ? 403 : 503 },
    );
  }
}
