// ไฟล์นี้ดึงรายชื่อคนที่มอบหมายงานได้ ส่งกลับไปให้หน้าเว็บเลือก
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import {
  ASSIGNABLE_ROLE_CODES,
  getUserPermissions,
  isAssignableRoleCode,
} from "@/lib/permissions";

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    const permissions = await getUserPermissions(user.id);
    if (!permissions.includes("jobs.create") && !permissions.includes("jobs.assign_supervisor")) {
      return NextResponse.json({ error: "ไม่มีสิทธิ์ดูรายชื่อผู้รับผิดชอบ" }, { status: 403 });
    }
    const [rows] = await getDatabase().execute(
      `SELECT u.id,u.display_name AS displayName,r.code AS role
       FROM users u JOIN roles r ON r.id=u.role_id
       WHERE u.is_active=1 AND u.suspended_at IS NULL AND u.deleted_at IS NULL
         AND r.is_active=1 AND r.code IN (?,?,?) ORDER BY u.display_name ASC`,
      [...ASSIGNABLE_ROLE_CODES, "head_technician"],
    );
    const users = rows as { id: string; displayName: string; role: string }[];
    return NextResponse.json({
      supervisors: users.filter((person) => person.role === "head_technician"),
      assistants: users.filter((person) => isAssignableRoleCode(person.role)),
    });
  } catch (error) {
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์ทำรายการ" : "ไม่สามารถโหลดรายชื่อได้" }, { status });
  }
}
