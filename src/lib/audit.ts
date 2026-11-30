// ไฟล์นี้เอาไว้บันทึกประวัติการทำงาน (audit log) ลงในฐานข้อมูล
// จะได้เช็กได้ว่าใครทำอะไรบ้างในระบบ
import "server-only";
import { randomUUID } from "node:crypto";
import type { PoolConnection } from "mysql2/promise";

export async function writeAuditLog(
  connection: PoolConnection,
  actorUserId: string,
  action: string,
  entityType: string,
  entityId: string | null,
  details: Record<string, string | number | boolean | null> = {},
) {
  await connection.execute(
    "INSERT INTO audit_logs (id,actor_user_id,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?)",
    [randomUUID(), actorUserId, action, entityType, entityId, JSON.stringify(details)],
  );
}
