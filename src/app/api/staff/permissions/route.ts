// ไฟล์นี้จัดการสิทธิ์ของพนักงานแต่ละ role (เฉพาะผู้ดูแลระบบเท่านั้น)
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import {
  isPermissionAllowedForRole,
  isRolePermissionGrantedByDefault,
  isSupportedRoleCode,
  type PermissionCode,
} from "@/lib/permissions";
import { readJsonObject } from "@/lib/request";
import { writeAuditLog } from "@/lib/audit";
import { validateCsrfToken } from "@/lib/csrf";

async function requireAdmin() {
  const user = await getCurrentUser();
  if (!user) return { response: NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 }) };
  if (user.role !== "admin") return { response: NextResponse.json({ error: "เฉพาะผู้ดูแลระบบเท่านั้นที่จัดการสิทธิ์ได้" }, { status: 403 }) };
  return { user };
}

export async function GET() {
  try {
    const auth = await requireAdmin();
    if (auth.response) return auth.response;
    const db = getDatabase();
    const [[roleRows], [permissions], [rows]] = await Promise.all([
      db.execute("SELECT code,name FROM roles WHERE is_active=1 ORDER BY name"),
      db.execute("SELECT code,name FROM permissions ORDER BY code"),
      db.execute(
        `SELECT r.code AS roleCode,p.code AS permissionCode,
          CASE WHEN r.code='admin' THEN TRUE ELSE COALESCE(rp.allowed,FALSE) END AS allowed
         FROM roles r CROSS JOIN permissions p
         LEFT JOIN role_permissions rp ON rp.role_id=r.id AND rp.permission_id=p.id
         WHERE r.is_active=1`,
      ),
    ]);
    const roles = (roleRows as { code: string; name: string }[]).filter((role) => isSupportedRoleCode(role.code));
    const grants = (rows as {
      roleCode: string;
      permissionCode: PermissionCode;
      allowed: boolean | number;
    }[])
      .filter((grant) => isSupportedRoleCode(grant.roleCode))
      .map((grant) => ({
        ...grant,
        allowed: (grant.allowed === true || grant.allowed === 1 ||
          isRolePermissionGrantedByDefault(grant.roleCode, grant.permissionCode)) &&
          isPermissionAllowedForRole(grant.roleCode, grant.permissionCode),
      }));
    return NextResponse.json({ roles, permissions, grants });
  } catch {
    return NextResponse.json({ error: "โหลด Permission Matrix ไม่สำเร็จ" }, { status: 503 });
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = await requireAdmin();
    if (auth.response) return auth.response;
    const body = await readJsonObject(request);
    if (!body || typeof body.roleCode !== "string" || !Array.isArray(body.permissions) || !body.permissions.every((item) => typeof item === "string")) {
      return NextResponse.json({ error: "ข้อมูล Permission ไม่ถูกต้อง" }, { status: 400 });
    }
    const roleCode = body.roleCode;

    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    if (roleCode === "admin") return NextResponse.json({ error: "ไม่อนุญาตให้แก้สิทธิ์ Admin เพื่อป้องกันการล็อกตัวเองออกจากระบบ" }, { status: 409 });
    if (!isSupportedRoleCode(roleCode)) {
      return NextResponse.json({ error: "ไม่รองรับบทบาทนี้" }, { status: 409 });
    }

    const db = getDatabase();
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [roleRows] = await connection.execute("SELECT id FROM roles WHERE code=? AND is_active=1 FOR UPDATE", [roleCode]);
      const role = (roleRows as { id: string }[])[0];
      if (!role) {
        await connection.rollback();
        return NextResponse.json({ error: "ไม่พบบทบาทที่ใช้งาน" }, { status: 404 });
      }
      const [permissionRows] = await connection.execute("SELECT id,code FROM permissions ORDER BY code");
      const available = permissionRows as { id: string; code: string }[];
      const allowedCodes = new Set(body.permissions as string[]);
      if (allowedCodes.size !== (body.permissions as string[]).length || [...allowedCodes].some((code) => !available.some((permission) => permission.code === code))) {
        await connection.rollback();
        return NextResponse.json({ error: "พบ Permission ที่ไม่มีอยู่หรือมีข้อมูลซ้ำ" }, { status: 400 });
      }
      if ([...allowedCodes].some((code) =>
        !isPermissionAllowedForRole(roleCode, code as PermissionCode))) {
        await connection.rollback();
        return NextResponse.json({ error: "มี Permission ที่ไม่อนุญาตสำหรับบทบาทนี้" }, { status: 409 });
      }
      if (roleCode !== "admin" && allowedCodes.has("users.manage")) {
        await connection.rollback();
        return NextResponse.json({ error: "สิทธิ์จัดการบัญชีสงวนไว้สำหรับ Admin" }, { status: 409 });
      }
      if (!["head_technician", "technician"].includes(roleCode) && allowedCodes.has("jobs.assign_supervisor")) {
        await connection.rollback();
        return NextResponse.json({ error: "สิทธิ์มอบหมายช่างสงวนไว้สำหรับ Head Technician และ Technician" }, { status: 409 });
      }
      if (roleCode === "head_technician" && (!allowedCodes.has("jobs.view") || !allowedCodes.has("jobs.assign_supervisor"))) {
        await connection.rollback();
        return NextResponse.json({ error: "หัวหน้าช่างต้องมีสิทธิ์ดูงานและมอบหมายผู้รับผิดชอบตาม workflow" }, { status: 409 });
      }
      for (const permission of available) {
        await connection.execute(
          `INSERT INTO role_permissions (role_id,permission_id,allowed) VALUES (?,?,?)
           ON DUPLICATE KEY UPDATE allowed=VALUES(allowed)`,
          [role.id, permission.id, allowedCodes.has(permission.code)],
        );
      }
      await writeAuditLog(connection, auth.user.id, "role.permissions_updated", "role", role.id, { roleCode, grantedCount: allowedCodes.size });
      await connection.commit();
      return NextResponse.json({ ok: true });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch {
    return NextResponse.json({ error: "บันทึกสิทธิ์ไม่สำเร็จ" }, { status: 503 });
  }
}
