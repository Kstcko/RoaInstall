// ไฟล์นี้จัดการสิทธิ์ของผู้ใช้ เช่น เช็กว่าแต่ละ role ทำอะไรได้บ้าง
// และมีฟังก์ชันช่วยเช็กสิทธิ์ก่อนทำรายการ
import "server-only";
import { getDatabase } from "./db";

export type RoleCode = "admin" | "store" | "user" | "head_technician";
export type PermissionCode =
  | "dashboard.view"
  | "jobs.view"
  | "jobs.create"
  | "jobs.update"
  | "jobs.delete"
  | "jobs.change_status"
  | "jobs.assign_supervisor"
  | "trash.view"
  | "trash.restore"
  | "trash.permanent_delete"
  | "users.manage";

export async function getUserPermissions(userId: string): Promise<PermissionCode[]> {
  const [rows] = await getDatabase().execute(
    `SELECT p.code
     FROM users u
     JOIN roles r ON r.id = u.role_id
     JOIN role_permissions rp ON rp.role_id = u.role_id
     JOIN permissions p ON p.id = rp.permission_id
     WHERE u.id = ? AND u.is_active = 1 AND r.is_active = 1 AND rp.allowed = 1`,
    [userId],
  );
  return (rows as { code: PermissionCode }[]).map((row) => row.code);
}

export async function hasPermission(
  userId: string,
  permission: PermissionCode,
): Promise<boolean> {
  const [rows] = await getDatabase().execute(
      `SELECT rp.allowed
       FROM users u
       JOIN roles r ON r.id = u.role_id
       JOIN role_permissions rp ON rp.role_id = u.role_id
       JOIN permissions p ON p.id = rp.permission_id
       WHERE u.id = ?
         AND u.is_active = 1
         AND r.is_active = 1
         AND p.code = ?
       LIMIT 1`,
      [userId, permission],
  );

  return Array.isArray(rows) && rows.length === 1 && (rows[0] as { allowed: number }).allowed === 1;
}



export async function requirePermission(userId: string, permission: PermissionCode): Promise<void> {
  if (!(await hasPermission(userId, permission))) throw new Error("FORBIDDEN");
}

// กติกาธุรกิจ: มีเพียง Head Technician เท่านั้นที่มอบหมาย/เปลี่ยนหัวหน้าช่างได้
// (ไม่ใช้สิทธิ์ jobs.assign_supervisor อย่างเดียว เพราะบาง role เดิมก็มีสิทธิ์นี้)
export function canAssignSupervisor(role: string): boolean {
  return role === "head_technician";
}
