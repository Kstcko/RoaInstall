// บันทึกประวัติการทำงานให้ตรงกับโครงสร้าง audit_logs ใน TiDB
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
  const [actors] = await connection.execute(
    "SELECT username,display_name AS displayName FROM users WHERE id=? LIMIT 1",
    [actorUserId],
  );
  const actor = (actors as { username: string; displayName: string }[])[0];
  const actorUsername = String(actor?.username || actorUserId).slice(0, 80);
  const actorDisplayName = String(actor?.displayName || actorUsername).slice(0, 160);
  const description = `${action}: ${entityType}${entityId ? ` (${entityId})` : ""}`.slice(0, 500);
  const afterData = Object.keys(details).length ? JSON.stringify(details) : null;

  await connection.execute(
    `INSERT INTO audit_logs
     (id,actor_user_id,actor_username,actor_display_name,action,target_type,target_id,description,after_data)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [
      randomUUID(),
      actorUserId,
      actorUsername,
      actorDisplayName,
      action.slice(0, 100),
      entityType.slice(0, 50),
      entityId,
      description,
      afterData,
    ],
  );
}
