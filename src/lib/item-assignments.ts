import "server-only";
import { randomUUID } from "node:crypto";
import type { PoolConnection } from "mysql2/promise";
import {
  ASSIGNABLE_ASSISTANT_ROLE_CODES,
  ASSIGNABLE_ROLE_CODES,
} from "./permissions";

export type ItemAssignment = {
  mainAssigneeId: string | null;
  assistantAssigneeId: string | null;
};

export type ItemAssigneePair = Pick<ItemAssignment, "mainAssigneeId" | "assistantAssigneeId">;

export type ItemMachineDetails = {
  id: string | null;
  itemName: string;
  serialNumber: string;
  department: string | null;
};

export type LockedAssignmentUser = {
  id: string;
  displayName: string;
  isActive: number | boolean;
  suspendedAt: string | null;
  deletedAt: string | null;
  roleId: string;
  roleCode: string;
  roleActive: number | boolean;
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

export async function lockAssignmentUsersInOrder(
  connection: PoolConnection,
  userIds: string[],
): Promise<Map<string, LockedAssignmentUser>> {
  const lockedUsers = new Map<string, LockedAssignmentUser>();
  const roleIds = new Set<string>();
  const orderedUserIds = [...new Set(userIds.map((id) => id.toLowerCase()))].sort();

  for (const userId of orderedUserIds) {
    const [rows] = await connection.execute(
      `SELECT id,display_name AS displayName,is_active AS isActive,
        suspended_at AS suspendedAt,deleted_at AS deletedAt,role_id AS roleId
       FROM users WHERE id=? FOR UPDATE`,
      [userId],
    );
    const user = (rows as Omit<LockedAssignmentUser, "roleCode" | "roleActive">[])[0];
    if (user) {
      roleIds.add(user.roleId.toLowerCase());
      lockedUsers.set(user.id.toLowerCase(), {
        ...user,
        roleCode: "",
        roleActive: 0,
      });
    }
  }

  const roles = new Map<string, { code: string; isActive: number | boolean }>();
  for (const roleId of [...roleIds].sort()) {
    const [rows] = await connection.execute(
      "SELECT id,code,is_active AS isActive FROM roles WHERE id=? FOR UPDATE",
      [roleId],
    );
    const role = (rows as { id: string; code: string; isActive: number | boolean }[])[0];
    if (role) roles.set(role.id.toLowerCase(), { code: role.code, isActive: role.isActive });
  }

  for (const user of lockedUsers.values()) {
    const role = roles.get(user.roleId.toLowerCase());
    if (role) {
      user.roleCode = role.code;
      user.roleActive = role.isActive;
    }
  }

  return lockedUsers;
}

export function isActiveAssignmentUser(user: LockedAssignmentUser | undefined): user is LockedAssignmentUser {
  return Boolean(user && Number(user.isActive) === 1 && !user.suspendedAt &&
    !user.deletedAt && Number(user.roleActive) === 1);
}

export function isAssignableMainAssignee(user: LockedAssignmentUser | undefined): user is LockedAssignmentUser {
  return isActiveAssignmentUser(user) &&
    ASSIGNABLE_ROLE_CODES.some((roleCode) => roleCode === user.roleCode);
}

export function isAssignableAssistant(user: LockedAssignmentUser | undefined): user is LockedAssignmentUser {
  return isActiveAssignmentUser(user) &&
    ASSIGNABLE_ASSISTANT_ROLE_CODES.some((roleCode) => roleCode === user.roleCode);
}

export function areValidItemAssignees(
  lockedUsers: ReadonlyMap<string, LockedAssignmentUser>,
  assignments: readonly ItemAssigneePair[],
): boolean {
  return assignments.every(({ mainAssigneeId, assistantAssigneeId }) => {
    if (assistantAssigneeId && !mainAssigneeId) return false;
    return (!mainAssigneeId ||
      isAssignableMainAssignee(lockedUsers.get(mainAssigneeId.toLowerCase()))) &&
      (!assistantAssigneeId ||
        isAssignableAssistant(lockedUsers.get(assistantAssigneeId.toLowerCase())));
  });
}

export async function validateItemAssignees(
  connection: PoolConnection,
  assignments: readonly ItemAssigneePair[],
): Promise<boolean> {
  const userIds = assignments.flatMap(({ mainAssigneeId, assistantAssigneeId }) =>
    [mainAssigneeId, assistantAssigneeId].filter((userId): userId is string => Boolean(userId)));
  const lockedUsers = await lockAssignmentUsersInOrder(connection, userIds);
  return areValidItemAssignees(lockedUsers, assignments);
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
  const mainChanged = !sameUser(oldMainAssigneeId, nextMainAssigneeId);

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
  if (mainChanged) {
    await connection.execute(
      "UPDATE install_job_items SET status='waiting',updated_by=? WHERE id=? AND deleted_at IS NULL AND status<>'done'",
      [actorId, itemId],
    );
  }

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
