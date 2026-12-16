// ไฟล์นี้จัดการบัญชีพนักงาน สำหรับหน้าจัดการพนักงาน (ดึงรายชื่อและสร้างบัญชีใหม่)
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getCurrentUser, hashPassword } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { readJsonObject } from "@/lib/request";
import { writeAuditLog } from "@/lib/audit";
import { validateCsrfToken } from "@/lib/csrf";

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    if (user.role !== "admin") return NextResponse.json({ error: "เฉพาะผู้ดูแลระบบเท่านั้นที่จัดการบัญชีได้" }, { status: 403 });
    await requirePermission(user.id, "users.manage");
    const db = getDatabase();
    const [[rows], [roles], [settings]] = await Promise.all([
      db.execute(
        `SELECT u.id,u.username,u.email,u.phone,u.display_name AS displayName,u.created_at AS createdAt,
          r.code AS role,r.name AS roleName,
          (u.is_active=1 AND u.suspended_at IS NULL) AS active,
          u.suspended_at AS suspendedAt,u.last_login_at AS lastLoginAt
         FROM users u JOIN roles r ON r.id=u.role_id
         WHERE u.deleted_at IS NULL
         ORDER BY u.is_active DESC,u.display_name ASC`,
      ),
      db.execute("SELECT code,name FROM roles WHERE is_active=1 ORDER BY name ASC"),
      db.execute("SELECT setting_value AS value FROM site_settings WHERE setting_key = ? LIMIT 1", ["developer_visible_to_admins"]),
    ]);
    const developerVisibleToAdmins = (settings as { value: string }[])[0]?.value === '1';
    return NextResponse.json({ users: rows, roles, developerVisibleToAdmins });
  } catch (error) {
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์จัดการบัญชี" : "ไม่สามารถโหลดข้อมูลพนักงานได้" }, { status });
  }
}

export async function POST(request: Request) {
  try {
    const actor = await getCurrentUser();
    if (!actor) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    if (actor.role !== "admin") return NextResponse.json({ error: "เฉพาะผู้ดูแลระบบเท่านั้นที่จัดการบัญชีได้" }, { status: 403 });
    await requirePermission(actor.id, "users.manage");
    const body = await readJsonObject(request);
    if (!body) return NextResponse.json({ error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });

    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    const username = typeof body.username === "string" ? body.username.trim() : "";
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const displayName = typeof body.displayName === "string" ? body.displayName.trim() : "";
    const phone = typeof body.phone === "string" ? body.phone.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const roleCode = typeof body.role === "string" ? body.role : "";
    if (!/^[a-zA-Z0-9._-]{3,80}$/.test(username) || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !displayName || displayName.length > 160 || phone.length > 30 || !/^[0-9+(). -]*$/.test(phone) || password.length < 12 || password.length > 256 || !roleCode) {
      return NextResponse.json({ error: "ตรวจสอบชื่อผู้ใช้ อีเมล ชื่อที่แสดง บทบาท และรหัสผ่านอย่างน้อย 12 ตัวอักษร" }, { status: 400 });
    }

    const db = getDatabase();
    const [roleRows] = await db.execute("SELECT id FROM roles WHERE code=? AND is_active=1 LIMIT 1", [roleCode]);
    const role = (roleRows as { id: string }[])[0];
    if (!role) return NextResponse.json({ error: "ไม่พบบทบาทที่ใช้งานได้" }, { status: 400 });
    const userId = randomUUID();
    const passwordHash = await hashPassword(password);
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      await connection.execute(
        `INSERT INTO users (id,username,email,phone,display_name,password_hash,role_id,is_active)
         VALUES (?,?,?,?,?,?,?,TRUE)`,
        [userId, username, email, phone || null, displayName, passwordHash, role.id],
      );
      await writeAuditLog(connection, actor.id, "user.created", "user", userId, { role: roleCode });
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      if (error && typeof error === "object" && "code" in error && error.code === "ER_DUP_ENTRY") {
        return NextResponse.json({ error: "ชื่อผู้ใช้หรืออีเมลนี้มีในระบบแล้ว" }, { status: 409 });
      }
      throw error;
    } finally {
      connection.release();
    }
    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (error) {
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์จัดการบัญชี" : "ไม่สามารถสร้างบัญชีได้" }, { status });
  }
}
