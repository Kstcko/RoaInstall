import "server-only";
import { randomUUID } from "node:crypto";
import type { Pool, PoolConnection } from "mysql2/promise";
import { ASSIGNABLE_ROLE_CODES } from "./permissions";

export type ItemProgressScope = {
  itemId: string;
  serialNumber: string;
  itemName: string;
  mainAssigneeId: string | null;
  assistantAssigneeId: string | null;
};

export type ItemProgressRow = {
  id: string;
  itemId: string;
  taskName: string;
  taskDescription: string | null;
  status: "waiting" | "progress" | "done";
  assignedUserId: string | null;
  startedAt: Date | string | null;
  completedAt: Date | string | null;
  createdBy: string;
  updatedBy: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
  deletedAt: Date | string | null;
  deletedBy: string | null;
  deletionSource: "task" | "item" | null;
  deletionBatchId: string | null;
  purgeNotifiedAt: Date | string | null;
};

const rolePlaceholders = ASSIGNABLE_ROLE_CODES.map(() => "?").join(",");

export async function getActiveItemProgressScope(
  database: Pool,
  jobId: string,
  itemId: string,
): Promise<ItemProgressScope | null> {
  const [rows] = await database.execute(
    `SELECT i.id AS itemId,i.serial_number AS serialNumber,i.item_name AS itemName,
      COALESCE(ia.main_assignee_id,i.assigned_user_id) AS mainAssigneeId,
      ia.assistant_assignee_id AS assistantAssigneeId
     FROM install_jobs j
     JOIN install_job_items i ON i.job_id=j.id
     LEFT JOIN item_assignments ia ON ia.item_id=i.id
     WHERE j.id=? AND i.id=? AND j.deleted_at IS NULL AND i.deleted_at IS NULL
     LIMIT 1`,
    [jobId, itemId],
  );
  return ((rows as ItemProgressScope[])[0] ?? null);
}

export async function lockActiveItemProgressScope(
  connection: PoolConnection,
  jobId: string,
  itemId: string,
): Promise<ItemProgressScope | null> {
  const [jobRows] = await connection.execute(
    "SELECT id FROM install_jobs WHERE id=? AND deleted_at IS NULL FOR UPDATE",
    [jobId],
  );
  if (!(jobRows as { id: string }[]).length) return null;

  const [itemRows] = await connection.execute(
    `SELECT id AS itemId,serial_number AS serialNumber,item_name AS itemName,
      assigned_user_id AS fallbackAssigneeId
     FROM install_job_items
     WHERE id=? AND job_id=? AND deleted_at IS NULL
     FOR UPDATE`,
    [itemId, jobId],
  );
  const item = (itemRows as (ItemProgressScope & { fallbackAssigneeId: string | null })[])[0];
  if (!item) return null;

  const [assignmentRows] = await connection.execute(
    `SELECT main_assignee_id AS mainAssigneeId,assistant_assignee_id AS assistantAssigneeId
     FROM item_assignments WHERE item_id=? FOR UPDATE`,
    [itemId],
  );
  const assignment = (assignmentRows as Pick<ItemProgressScope, "mainAssigneeId" | "assistantAssigneeId">[])[0];

  return {
    itemId: item.itemId,
    serialNumber: item.serialNumber,
    itemName: item.itemName,
    mainAssigneeId: assignment?.mainAssigneeId ?? item.fallbackAssigneeId,
    assistantAssigneeId: assignment?.assistantAssigneeId ?? null,
  };
}

export async function lockItemProgress(
  connection: PoolConnection,
  itemId: string,
  progressId: string,
  includeDeleted = false,
): Promise<ItemProgressRow | null> {
  const deletedFilter = includeDeleted ? "deleted_at IS NOT NULL" : "deleted_at IS NULL";
  const [rows] = await connection.execute(
    `SELECT id,item_id AS itemId,task_name AS taskName,task_description AS taskDescription,status,
      assigned_user_id AS assignedUserId,started_at AS startedAt,completed_at AS completedAt,
      created_by AS createdBy,updated_by AS updatedBy,created_at AS createdAt,updated_at AS updatedAt,
      deleted_at AS deletedAt,deleted_by AS deletedBy,deletion_source AS deletionSource,
      deletion_batch_id AS deletionBatchId,purge_notified_at AS purgeNotifiedAt
     FROM item_progress
     WHERE id=? AND item_id=? AND ${deletedFilter}
     FOR UPDATE`,
    [progressId, itemId],
  );
  return ((rows as ItemProgressRow[])[0] ?? null);
}

export function isAssignedItemWriter(
  role: string,
  userId: string,
  item: ItemProgressScope,
): boolean {
  if (role === "head_technician") return true;
  if (role !== "technician") return false;
  const normalizedUserId = userId.toLowerCase();
  return [item.mainAssigneeId, item.assistantAssigneeId]
    .some((assigneeId) => assigneeId?.toLowerCase() === normalizedUserId);
}

export async function isValidProgressAssignee(
  connection: PoolConnection,
  userId: string,
): Promise<boolean> {
  const [rows] = await connection.execute(
    `SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id
     WHERE u.id=? AND u.is_active=1 AND u.suspended_at IS NULL AND u.deleted_at IS NULL
       AND r.is_active=1 AND r.code IN (${rolePlaceholders})
     FOR UPDATE`,
    [userId, ...ASSIGNABLE_ROLE_CODES],
  );
  return (rows as { id: string }[]).length === 1;
}

export type ItemProgressLogAction =
  | "created"
  | "updated"
  | "status_changed"
  | "assigned"
  | "unassigned"
  | "trashed"
  | "restored";

export async function writeItemProgressLog(
  connection: PoolConnection,
  item: Pick<ItemProgressScope, "itemId" | "serialNumber">,
  progressId: string,
  taskName: string,
  action: ItemProgressLogAction,
  oldData: Record<string, unknown> | null,
  newData: Record<string, unknown> | null,
  changedBy: string,
): Promise<void> {
  await connection.execute(
    `INSERT INTO item_progress_logs
     (id,progress_id,item_id,serial_number_snapshot,task_name_snapshot,action,old_data,new_data,changed_by)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [
      randomUUID(),
      progressId,
      item.itemId,
      item.serialNumber,
      taskName,
      action,
      oldData === null ? null : JSON.stringify(oldData),
      newData === null ? null : JSON.stringify(newData),
      changedBy,
    ],
  );
}

export const progressUuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function normalizeOptionalAssignee(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value !== "string") return undefined;
  const normalized = value.toLowerCase();
  return progressUuidPattern.test(normalized) ? normalized : undefined;
}

export function normalizeTaskName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const taskName = value.trim();
  return taskName.length > 0 && taskName.length <= 255 ? taskName : undefined;
}

export function normalizeTaskDescription(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string" || value.length > 16_000) return undefined;
  return value;
}
