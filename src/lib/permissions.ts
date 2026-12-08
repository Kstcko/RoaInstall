// ไฟล์นี้จัดการสิทธิ์ของผู้ใช้ เช่น เช็กว่าแต่ละ role ทำอะไรได้บ้าง
// และมีฟังก์ชันช่วยเช็กสิทธิ์ก่อนทำรายการ
import "server-only";
import { getDatabase } from "./db";

const supportedRoleCodes = [
  "admin",
  "store",
  "user",
  "head_technician",
  "technician",
  "intern",
] as const;
const supportedRoleCodeSet: ReadonlySet<string> = new Set(supportedRoleCodes);
const supportedRoleCodePlaceholders = supportedRoleCodes.map(() => "?").join(",");

export type RoleCode = (typeof supportedRoleCodes)[number];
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

type RolePermissionRow = {
  role: string;
  code: PermissionCode;
  allowed: number | null;
};

export function resolvePermissions(
  role: string,
  permissions: readonly RolePermissionRow[],
): PermissionCode[] {
  if (!supportedRoleCodeSet.has(role)) return [];
  if (role === "admin") return permissions.map((permission) => permission.code);
  return permissions
    .filter((permission) => permission.allowed === 1)
    .map((permission) => permission.code);
}

export async function getUserPermissions(userId: string): Promise<PermissionCode[]> {
  const [rows] = await getDatabase().execute(
    `SELECT r.code AS role,p.code,rp.allowed
     FROM users u
     JOIN roles r ON r.id = u.role_id
     CROSS JOIN permissions p
     LEFT JOIN role_permissions rp ON rp.role_id = u.role_id AND rp.permission_id = p.id
     WHERE u.id = ? AND u.is_active = 1 AND r.is_active = 1
       AND r.code IN (${supportedRoleCodePlaceholders})`,
    [userId, ...supportedRoleCodes],
  );
  const permissions = rows as RolePermissionRow[];
  return permissions.length ? resolvePermissions(permissions[0].role, permissions) : [];
}

export async function hasPermission(
  userId: string,
  permission: PermissionCode,
): Promise<boolean> {
  const [rows] = await getDatabase().execute(
    `SELECT 1 AS allowed
     FROM users u
     JOIN roles r ON r.id = u.role_id
     JOIN permissions p ON p.code = ?
     LEFT JOIN role_permissions rp ON rp.role_id = u.role_id AND rp.permission_id = p.id
     WHERE u.id = ?
       AND u.is_active = 1
       AND r.is_active = 1
       AND r.code IN (${supportedRoleCodePlaceholders})
       AND (r.code = 'admin' OR rp.allowed = 1)
     LIMIT 1`,
    [permission, userId, ...supportedRoleCodes],
  );

  return Array.isArray(rows) && rows.length === 1;
}



export async function requirePermission(userId: string, permission: PermissionCode): Promise<void> {
  if (!(await hasPermission(userId, permission))) throw new Error("FORBIDDEN");
}

// กติกาธุรกิจ: มีเพียง Head Technician เท่านั้นที่มอบหมาย/เปลี่ยนหัวหน้าช่างได้
// (ไม่ใช้สิทธิ์ jobs.assign_supervisor อย่างเดียว เพราะบาง role เดิมก็มีสิทธิ์นี้)
export function canAssignSupervisor(role: string): boolean {
  return role === "head_technician";
}
