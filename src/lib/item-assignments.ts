import "server-only";
import { randomUUID } from "node:crypto";
import type { PoolConnection } from "mysql2/promise";
import { ASSIGNABLE_ROLE_CODES } from "./permissions";

export type ItemAssignment = {
  mainAssigneeId: string | null;
  assistantAssigneeId: string | null;
};

export type ItemMachineDetails = {
  id: string | null;
  itemName: string;
  serialNumber: string;
  department: string | null;
};

export function hasItemMachineDetailsChanged(
  existingItems: readonly (ItemMachineDetails & { id: string })[],
  nextItems: readonly ItemMachineDetails[],
): boolean {
  if (existingItems.length !== nextItems.length) return true;

  const existingById = new Map(
    existingItems.map((item) => [item.id.toLowerCase(), item]),
  );
  return nextItems.some((item) => {
    if (!item.id) return true;
    const existing = existingById.get(item.id.toLowerCase());
    return !existing ||
      existing.itemName !== item.itemName ||
      existing.serialNumber !== item.serialNumber ||
      existing.department !== item.department;
  });
}

export async function validateItemAssignees(connection: PoolConnection, userIds: string[]): Promise<boolean> {
  const uniqueIds = [...new Set(userIds.map((id) => id.toLowerCase()))];
  if (!uniqueIds.length) return true;

  const rolePlaceholders = ASSIGNABLE_ROLE_CODES.map(() => "?").join(",");
  const [rows] = await connection.execute(
    `SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id
     WHERE u.id IN (${uniqueIds.map(() => "?").join(",")})
       AND u.is_active=1 AND u.suspended_at IS NULL AND u.deleted_at IS NULL
       AND r.is_active=1 AND r.code IN (${rolePlaceholders})`,
    [...uniqueIds, ...ASSIGNABLE_ROLE_CODES],
  );
  return (rows as { id: string }[]).length === uniqueIds.length;
}

type ExistingAssignment = {
  id: string;
  mainAssigneeId: string;
  assistantAssigneeId: string | null;
};

function sameUser(left: string | null, right: string | null) {
  return left?.toLowerCase() === right?.toLowerCase();
}

export async function saveItemAssignment(
  connection: PoolConnection,
  itemId: string,
  serialNumber: string,
  assignment: ItemAssignment,
  actorId: string,
) {
  const [assignmentRows] = await connection.execute(
    `SELECT id,main_assignee_id AS mainAssigneeId,assistant_assignee_id AS assistantAssigneeId
     FROM item_assignments WHERE item_id=? FOR UPDATE`,
    [itemId],
  );
  const existing = (assignmentRows as ExistingAssignment[])[0];
  let oldMainAssigneeId: string | null = existing?.mainAssigneeId ?? null;
  const oldAssistantAssigneeId = existing?.assistantAssigneeId ?? null;

  if (!existing) {
    const [itemRows] = await connection.execute(
      "SELECT assigned_user_id AS assignedUserId FROM install_job_items WHERE id=? FOR UPDATE",
      [itemId],
    );
    oldMainAssigneeId = (itemRows as { assignedUserId: string | null }[])[0]?.assignedUserId ?? null;
  }

  const nextMainAssigneeId = assignment.mainAssigneeId;
  const nextAssistantAssigneeId = assignment.assistantAssigneeId;
  if (nextAssistantAssigneeId && !nextMainAssigneeId) {
    throw new Error("ITEM_ASSISTANT_REQUIRES_MAIN_ASSIGNEE");
  }

  const changed =
    !sameUser(oldMainAssigneeId, nextMainAssigneeId) ||
    !sameUser(oldAssistantAssigneeId, nextAssistantAssigneeId);

  if (nextMainAssigneeId) {
    if (existing) {
      await connection.execute(
        `UPDATE item_assignments
         SET main_assignee_id=?,assistant_assignee_id=?,assigned_by=?
         WHERE id=?`,
        [nextMainAssigneeId, nextAssistantAssigneeId, actorId, existing.id],
      );
    } else {
      await connection.execute(
        `INSERT INTO item_assignments
         (id,item_id,main_assignee_id,assistant_assignee_id,assigned_by)
         VALUES (?,?,?,?,?)`,
        [randomUUID(), itemId, nextMainAssigneeId, nextAssistantAssigneeId, actorId],
      );
    }
  } else if (existing) {
    await connection.execute("DELETE FROM item_assignments WHERE id=?", [existing.id]);
  }

  await connection.execute(
    "UPDATE install_job_items SET assigned_user_id=?,updated_by=? WHERE id=?",
    [nextMainAssigneeId, actorId, itemId],
  );

  if (changed) {
    const action = nextMainAssigneeId ? (oldMainAssigneeId ? "updated" : "assigned") : "removed";
    await connection.execute(
      `INSERT INTO item_assignment_logs
       (id,item_id,serial_number_snapshot,old_main_assignee_id,new_main_assignee_id,
        old_assistant_assignee_id,new_assistant_assignee_id,action,changed_by)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [
        randomUUID(),
        itemId,
        serialNumber,
        oldMainAssigneeId,
        nextMainAssigneeId,
        oldAssistantAssigneeId,
        nextAssistantAssigneeId,
        action,
        actorId,
      ],
    );
  }
}
