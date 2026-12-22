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
export const ASSIGNABLE_ROLE_CODES = ["head_technician", "technician"] as const;
export const ASSIGNABLE_ASSISTANT_ROLE_CODES = ["head_technician", "technician", "intern"] as const;
const assignableRoleCodeSet: ReadonlySet<string> = new Set(ASSIGNABLE_ROLE_CODES);
const assignableAssistantRoleCodeSet: ReadonlySet<string> = new Set(ASSIGNABLE_ASSISTANT_ROLE_CODES);
const supportedRoleCodeSet: ReadonlySet<string> = new Set(supportedRoleCodes);
const supportedRoleCodePlaceholders = supportedRoleCodes.map(() => "?").join(",");
const progressPermissionCodes = [
  "progress.view",
  "progress.create",
  "progress.update",
  "progress.delete",
  "progress.restore",
  "progress.change_status",
] as const;
const roleDeniedPermissions: Partial<Record<RoleCode, ReadonlySet<PermissionCode>>> = {
  store: new Set(["jobs.assign_supervisor", "users.manage"]),
  head_technician: new Set([
    "jobs.delete",
    "trash.view",
    "trash.restore",
    "trash.permanent_delete",
    "users.manage",
  ]),
  technician: new Set([
    "jobs.create",
    "jobs.update",
    "jobs.delete",
    "jobs.assign_supervisor",
    "trash.view",
    "trash.restore",
    "trash.permanent_delete",
    "users.manage",
  ]),
};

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
  | "users.manage"
  | (typeof progressPermissionCodes)[number];

const allPermissionCodes: readonly PermissionCode[] = [
  "dashboard.view",
  "jobs.view",
  "jobs.create",
  "jobs.update",
  "jobs.delete",
  "jobs.change_status",
  "jobs.assign_supervisor",
  "trash.view",
  "trash.restore",
  "trash.permanent_delete",
  "users.manage",
  ...progressPermissionCodes,
];
const internAllowedPermissions: ReadonlySet<PermissionCode> = new Set([
  "dashboard.view",
  "jobs.view",
  "progress.view",
]);
const hardDeniedPermissions: Partial<Record<RoleCode, ReadonlySet<PermissionCode>>> = {
  admin: new Set([
    "jobs.change_status",
    "jobs.assign_supervisor",
    "progress.create",
    "progress.update",
    "progress.delete",
    "progress.restore",
    "progress.change_status",
  ]),
  store: new Set([
    "jobs.change_status",
    "jobs.assign_supervisor",
    "progress.create",
    "progress.update",
    "progress.delete",
    "progress.restore",
    "progress.change_status",
  ]),
  user: new Set([
    "jobs.create",
    "jobs.update",
    "jobs.delete",
    "jobs.change_status",
    "jobs.assign_supervisor",
    "trash.restore",
    "trash.permanent_delete",
    "users.manage",
    "progress.create",
    "progress.update",
    "progress.delete",
    "progress.restore",
    "progress.change_status",
  ]),
  head_technician: new Set([
    "jobs.update",
    "jobs.delete",
    "trash.view",
    "trash.restore",
    "trash.permanent_delete",
  ]),
  technician: new Set([
    "jobs.create",
    "jobs.update",
    "jobs.delete",
    "jobs.assign_supervisor",
    "trash.restore",
    "trash.permanent_delete",
    "users.manage",
  ]),
};

export function isKnownPermissionCode(permission: string): permission is PermissionCode {
  return allPermissionCodes.includes(permission as PermissionCode);
}

const roleDefaultPermissions: Partial<Record<RoleCode, ReadonlySet<PermissionCode>>> = {
  admin: new Set(["progress.view"]),
  head_technician: new Set(progressPermissionCodes),
  technician: new Set([
    "progress.view",
    "progress.create",
    "progress.update",
    "progress.delete",
    "progress.restore",
    "progress.change_status",
    "jobs.change_status",
  ]),
  intern: new Set(["progress.view"]),
};

export function isSupportedRoleCode(role: string): role is RoleCode {
  return supportedRoleCodeSet.has(role);
}

export function isAssignableRoleCode(role: string): role is (typeof ASSIGNABLE_ROLE_CODES)[number] {
  return assignableRoleCodeSet.has(role);
}

export function isAssignableAssistantRoleCode(
  role: string,
): role is (typeof ASSIGNABLE_ASSISTANT_ROLE_CODES)[number] {
  return assignableAssistantRoleCodeSet.has(role);
}

function isHardDeniedForRole(role: RoleCode, permission: PermissionCode): boolean {
  if (role === "intern") return !internAllowedPermissions.has(permission);
  return Boolean(hardDeniedPermissions[role]?.has(permission));
}

export function isPermissionAllowedForRole(role: string, permission: PermissionCode): boolean {
  if (!isSupportedRoleCode(role) || !isKnownPermissionCode(permission)) return false;
  if (isHardDeniedForRole(role, permission)) return false;
  return role === "admin" || !roleDeniedPermissions[role]?.has(permission);
}

export function isPermissionOverrideAllowedForRole(role: string, permission: PermissionCode): boolean {
  if (!isSupportedRoleCode(role) || !isKnownPermissionCode(permission)) return false;
  return !isHardDeniedForRole(role, permission);
}

export function isRolePermissionGrantedByDefault(role: string, permission: PermissionCode): boolean {
  return isSupportedRoleCode(role) && Boolean(roleDefaultPermissions[role]?.has(permission));
}

type RolePermissionRow = {
  role: string;
  code: PermissionCode | null;
  allowed: number | null;
  overrideAllowed?: number | null;
};

export function resolvePermissions(
  role: string,
  permissions: readonly RolePermissionRow[],
): PermissionCode[] {
  if (!isSupportedRoleCode(role)) return [];
  const rolePermissions = permissions.filter((permission) => permission.role === role);
  const roleDefaults = roleDefaultPermissions[role] || new Set<PermissionCode>();
  const roleGrants = new Set(
    rolePermissions
      .flatMap((permission) =>
        permission.code !== null && permission.allowed === 1 ? [permission.code] : []),
  );
  const userOverrides = new Map<PermissionCode, number>();

  for (const permission of rolePermissions) {
    if (permission.code === null) continue;
    if (permission.overrideAllowed === 0) {
      userOverrides.set(permission.code, 0);
    } else if (permission.overrideAllowed === 1 && !userOverrides.has(permission.code)) {
      userOverrides.set(permission.code, 1);
    }
  }

  const permissionCodes = new Set<PermissionCode>([
    ...roleDefaults,
    ...rolePermissions
      .map((permission) => permission.code)
      .filter((permission): permission is PermissionCode => permission !== null),
  ]);
  return [...permissionCodes].filter((permission) => {
    if (!isKnownPermissionCode(permission)) return false;
    if (isHardDeniedForRole(role, permission)) return false;
    if (role === "admin") return true;

    const userOverride = userOverrides.get(permission);
    if (userOverride === 0) return false;
    if (userOverride === 1) return true;
    if (!isPermissionAllowedForRole(role, permission)) return false;
    return roleDefaults.has(permission) || roleGrants.has(permission);
  });
}

export async function getUserPermissions(userId: string): Promise<PermissionCode[]> {
  const [rows] = await getDatabase().execute(
    `SELECT r.code AS role,p.code,rp.allowed,
       CASE WHEN upo.status='approved' AND upo.revoked_at IS NULL
         AND (upo.expires_at IS NULL OR upo.expires_at > UTC_TIMESTAMP(3))
         THEN upo.allowed ELSE NULL END AS overrideAllowed
     FROM users u
     JOIN roles r ON r.id = u.role_id
     LEFT JOIN permissions p ON TRUE
     LEFT JOIN role_permissions rp ON rp.role_id = u.role_id AND rp.permission_id = p.id
     LEFT JOIN user_permission_overrides upo ON upo.user_id = u.id AND upo.permission_id = p.id
     WHERE u.id = ? AND u.is_active = 1 AND r.is_active = 1
       AND r.code IN (${supportedRoleCodePlaceholders})`,
    [userId, ...supportedRoleCodes],
  );
  const permissions = rows as RolePermissionRow[];
  if (!permissions.length) return [];

  const role = permissions[0].role;
  const knownCatalogCodes = new Set(
    permissions.flatMap((permission) => permission.code === null ? [] : [permission.code]),
  );
  const missingKnownPermissions = allPermissionCodes
    .filter((code) => !knownCatalogCodes.has(code))
    .map((code) => ({ role, code, allowed: null, overrideAllowed: null }));
  return resolvePermissions(role, [...permissions, ...missingKnownPermissions]);
}

export async function hasPermission(
  userId: string,
  permission: PermissionCode,
): Promise<boolean> {
  const [rows] = await getDatabase().execute(
    `SELECT r.code AS role,COALESCE(rp.allowed,0) AS allowed,
       CASE WHEN upo.status='approved' AND upo.revoked_at IS NULL
         AND (upo.expires_at IS NULL OR upo.expires_at > UTC_TIMESTAMP(3))
         THEN upo.allowed ELSE NULL END AS overrideAllowed
     FROM users u
     JOIN roles r ON r.id = u.role_id
     LEFT JOIN permissions p ON p.code = ?
     LEFT JOIN role_permissions rp ON rp.role_id = u.role_id AND rp.permission_id = p.id
     LEFT JOIN user_permission_overrides upo ON upo.user_id = u.id AND upo.permission_id = p.id
     WHERE u.id = ?
       AND u.is_active = 1
       AND r.is_active = 1
       AND r.code IN (${supportedRoleCodePlaceholders})
     LIMIT 1`,
    [permission, userId, ...supportedRoleCodes],
  );

  const row = (rows as {
    role: string;
    allowed: number | null;
    overrideAllowed: number | null;
  }[])[0];
  return Boolean(row && resolvePermissions(row.role, [{
    role: row.role,
    code: permission,
    allowed: row.allowed,
    overrideAllowed: row.overrideAllowed,
  }]).includes(permission));
}



export async function requirePermission(userId: string, permission: PermissionCode): Promise<void> {
  if (!(await hasPermission(userId, permission))) throw new Error("FORBIDDEN");
}

// กติกาธุรกิจ: มีเพียง Head Technician เท่านั้นที่มอบหมาย/เปลี่ยนหัวหน้าช่างได้
// (ไม่ใช้สิทธิ์ jobs.assign_supervisor อย่างเดียว เพราะบาง role เดิมก็มีสิทธิ์นี้)
export function canAssignSupervisor(role: string): boolean {
  return role === "head_technician";
}
