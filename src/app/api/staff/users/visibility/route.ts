// ไฟล์นี้กำหนดว่าจะให้ผู้ดูแลเห็นข้อมูลผู้พัฒนาหรือไม่
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { readJsonObject } from "@/lib/request";
import { validateCsrfToken } from "@/lib/csrf";
import { writeAuditLog } from "@/lib/audit";

export async function POST(request: Request) {
  try {
    const actor = await getCurrentUser();
    if (!actor) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    if (actor.role !== "admin") return NextResponse.json({ error: "เฉพาะผู้ดูแลระบบเท่านั้นที่จัดการการตั้งค่านี้ได้" }, { status: 403 });
    await requirePermission(actor.id, "users.manage");

    const body = await readJsonObject(request);
    if (!body || typeof body.visible !== "boolean") {
      return NextResponse.json({ error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
    }

    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    const visible = body.visible;

    const db = getDatabase();
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const settingKey = "developer_visible_to_admins";
      const settingValue = visible ? "1" : "0";
      const [settingRows] = await connection.execute(
        "SELECT id,setting_value AS oldValue FROM site_settings WHERE setting_key=? FOR UPDATE",
        [settingKey],
      );
      const existingSetting = (settingRows as { id: string; oldValue: string }[])[0];
      const settingId = existingSetting?.id ?? randomUUID();
      if (existingSetting) {
        await connection.execute(
          "UPDATE site_settings SET setting_value=?,updated_by=? WHERE id=?",
          [settingValue, actor.id, settingId],
        );
      } else {
        await connection.execute(
          "INSERT INTO site_settings (id,setting_key,setting_value,description,updated_by) VALUES (?,?,?,?,?)",
          [settingId, settingKey, settingValue, "แสดงข้อมูลผู้พัฒนาแก่ผู้ดูแลระบบ", actor.id],
        );
      }
      await connection.execute(
        "INSERT INTO site_setting_logs (id,setting_id,setting_key_snapshot,old_value,new_value,changed_by) VALUES (?,?,?,?,?,?)",
        [randomUUID(), settingId, settingKey, existingSetting?.oldValue ?? null, settingValue, actor.id],
      );
      await writeAuditLog(connection, actor.id, "developer_visibility.changed", "setting", "developer_visible_to_admins", { visible });
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }

    return NextResponse.json({ ok: true, developerVisibleToAdmins: visible });
  } catch (error) {
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์จัดการบัญชี" : "ไม่สามารถบันทึกการอนุญาตได้" }, { status });
  }
}