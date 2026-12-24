import type { PoolConnection } from "mysql2/promise";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  areValidItemAssignees,
  hasItemMachineDetailsChanged,
  lockAssignmentUsersInOrder,
  saveItemAssignment,
  validateItemAssignees,
} from "./item-assignments";

describe("hasItemMachineDetailsChanged", () => {
  const existing = [
    { id: "item-1", itemName: "Device A", serialNumber: "SN-001", department: "Ops" },
  ];

  it("allows assignment-only changes without changing machine details", () => {
    expect(hasItemMachineDetailsChanged(existing, [
      { ...existing[0], id: "ITEM-1" },
    ])).toBe(false);
  });

  it("detects machine detail changes and item creation or removal", () => {
    expect(hasItemMachineDetailsChanged(existing, [
      { ...existing[0], itemName: "Device B" },
    ])).toBe(true);
    expect(hasItemMachineDetailsChanged(existing, [])).toBe(true);
    expect(hasItemMachineDetailsChanged(existing, [
      { id: null, itemName: "Device B", serialNumber: "SN-002", department: null },
    ])).toBe(true);
  });
});

describe("saveItemAssignment", () => {
  beforeEach(() => vi.clearAllMocks());

  it("removes existing assignees and writes a removed log with the serial snapshot", async () => {
    const execute = vi.fn()
      .mockResolvedValueOnce([[
        { id: "assignment-1", mainAssigneeId: "main-user", assistantAssigneeId: "assistant-user" },
      ], []])
      .mockResolvedValue([ { affectedRows: 1 }, [] ]);
    const connection = { execute } as unknown as PoolConnection;

    await saveItemAssignment(connection, "item-1", "SN-001", {
      mainAssigneeId: null,
      assistantAssigneeId: null,
    }, "actor-1");

    expect(execute).toHaveBeenCalledWith("DELETE FROM item_assignments WHERE id=?", ["assignment-1"]);
    expect(execute).toHaveBeenCalledWith(
      "UPDATE install_job_items SET assigned_user_id=?,updated_by=? WHERE id=?",
      [null, "actor-1", "item-1"],
    );
    const logCall = execute.mock.calls.find(([query]) =>
      typeof query === "string" && query.includes("INSERT INTO item_assignment_logs"),
    );
    expect(logCall).toBeDefined();
    expect(logCall?.[1]).toEqual([
      expect.any(String),
      "item-1",
      "SN-001",
      "main-user",
      null,
      "assistant-user",
      null,
      "removed",
      "actor-1",
    ]);
  });

  it("returns an S/N to waiting when the Main assignee changes", async () => {
    const execute = vi.fn()
      .mockResolvedValueOnce([[
        { id: "assignment-1", mainAssigneeId: "main-1", assistantAssigneeId: null },
      ], []])
      .mockResolvedValue([ { affectedRows: 1 }, [] ]);
    const connection = { execute } as unknown as PoolConnection;

    await saveItemAssignment(connection, "item-1", "SN-001", {
      mainAssigneeId: "main-2",
      assistantAssigneeId: null,
    }, "actor-1");

    expect(execute).toHaveBeenCalledWith(
      "UPDATE install_job_items SET status='waiting',updated_by=? WHERE id=? AND deleted_at IS NULL AND status<>'done'",
      ["actor-1", "item-1"],
    );
  });

  it("does not return an S/N to waiting when only the Assistant changes", async () => {
    const execute = vi.fn()
      .mockResolvedValueOnce([[
        { id: "assignment-1", mainAssigneeId: "main-1", assistantAssigneeId: "assistant-1" },
      ], []])
      .mockResolvedValue([ { affectedRows: 1 }, [] ]);
    const connection = { execute } as unknown as PoolConnection;

    await saveItemAssignment(connection, "item-1", "SN-001", {
      mainAssigneeId: "main-1",
      assistantAssigneeId: "assistant-2",
    }, "actor-1");

    expect(execute).not.toHaveBeenCalledWith(
      "UPDATE install_job_items SET status='waiting',updated_by=? WHERE id=? AND deleted_at IS NULL AND status<>'done'",
      expect.anything(),
    );
  });

  it("removes only the Assistant and preserves Main assignment", async () => {
    const execute = vi.fn()
      .mockResolvedValueOnce([[
        { id: "assignment-1", mainAssigneeId: "main-1", assistantAssigneeId: "assistant-1" },
      ], []])
      .mockResolvedValue([ { affectedRows: 1 }, [] ]);
    const connection = { execute } as unknown as PoolConnection;

    await saveItemAssignment(connection, "item-1", "SN-001", {
      mainAssigneeId: "main-1",
      assistantAssigneeId: null,
    }, "actor-1");

    expect(execute).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE item_assignments"),
      ["main-1", null, "actor-1", "assignment-1"],
    );
  });

  it("removes Main only while preserving no Assistant assignment", async () => {
    const execute = vi.fn()
      .mockResolvedValueOnce([[
        { id: "assignment-1", mainAssigneeId: "main-1", assistantAssigneeId: null },
      ], []])
      .mockResolvedValue([ { affectedRows: 1 }, [] ]);
    const connection = { execute } as unknown as PoolConnection;

    await saveItemAssignment(connection, "item-1", "SN-001", {
      mainAssigneeId: null,
      assistantAssigneeId: null,
    }, "actor-1");

    expect(execute).toHaveBeenCalledWith("DELETE FROM item_assignments WHERE id=?", ["assignment-1"]);
  });

  it("does not write assignment history when there was no assignment", async () => {
    const execute = vi.fn()
      .mockResolvedValueOnce([[], []])
      .mockResolvedValue([[
        { assignedUserId: null },
      ], []])
      .mockResolvedValue([ { affectedRows: 1 }, [] ]);
    const connection = { execute } as unknown as PoolConnection;

    await saveItemAssignment(connection, "item-1", "SN-001", {
      mainAssigneeId: null,
      assistantAssigneeId: null,
    }, "actor-1");

    expect(execute.mock.calls.some(([query]) =>
      typeof query === "string" && query.includes("INSERT INTO item_assignment_logs"),
    )).toBe(false);
  });
});

describe("validateItemAssignees", () => {
  it("locks user rows and role rows in deterministic order before accepting assignees", async () => {
    const userRows = new Map([
      ["user-b", {
        id: "user-b",
        displayName: "Technician B",
        isActive: 1,
        suspendedAt: null,
        deletedAt: null,
        roleId: "role-b",
      }],
      ["user-a", {
        id: "user-a",
        displayName: "Technician A",
        isActive: 1,
        suspendedAt: null,
        deletedAt: null,
        roleId: "role-a",
      }],
    ]);
    const roleRows = new Map([
      ["role-b", { id: "role-b", code: "technician", isActive: 1 }],
      ["role-a", { id: "role-a", code: "head_technician", isActive: 1 }],
    ]);
    const execute = vi.fn(async (query: string, values: string[]) => {
      const id = values[0].toLowerCase();
      if (query.includes("FROM users WHERE id=? FOR UPDATE")) {
        return [[userRows.get(id)].filter(Boolean), []];
      }
      if (query.includes("FROM roles WHERE id=? FOR UPDATE")) {
        return [[roleRows.get(id)].filter(Boolean), []];
      }
      return [[], []];
    });
    const connection = { execute } as unknown as PoolConnection;

    const lockedUsers = await lockAssignmentUsersInOrder(connection, ["user-b", "user-a"]);

    expect(execute.mock.calls.map(([, values]) => values[0])).toEqual([
      "user-a",
      "user-b",
      "role-a",
      "role-b",
    ]);
    expect(execute.mock.calls.every(([query]) => query.includes("FOR UPDATE"))).toBe(true);
    expect(areValidItemAssignees(lockedUsers, [
      { mainAssigneeId: "user-b", assistantAssigneeId: null },
      { mainAssigneeId: "user-a", assistantAssigneeId: null },
    ])).toBe(true);
  });

  it("allows Intern only as Assistant, with active technical Main and Assistant users", () => {
    const lockedUsers = new Map([
      ["head", {
        id: "head",
        displayName: "Head",
        isActive: 1,
        suspendedAt: null,
        deletedAt: null,
        roleId: "head-role",
        roleCode: "head_technician",
        roleActive: 1,
      }],
      ["technician", {
        id: "technician",
        displayName: "Technician",
        isActive: 1,
        suspendedAt: null,
        deletedAt: null,
        roleId: "tech-role",
        roleCode: "technician",
        roleActive: 1,
      }],
      ["intern", {
        id: "intern",
        displayName: "Intern",
        isActive: 1,
        suspendedAt: null,
        deletedAt: null,
        roleId: "intern-role",
        roleCode: "intern",
        roleActive: 1,
      }],
      ["store", {
        id: "store",
        displayName: "Store",
        isActive: 1,
        suspendedAt: null,
        deletedAt: null,
        roleId: "store-role",
        roleCode: "store",
        roleActive: 1,
      }],
    ]);

    expect(areValidItemAssignees(lockedUsers, [
      { mainAssigneeId: "technician", assistantAssigneeId: "intern" },
      { mainAssigneeId: "technician", assistantAssigneeId: "head" },
      { mainAssigneeId: "head", assistantAssigneeId: "technician" },
      { mainAssigneeId: "head", assistantAssigneeId: null },
    ])).toBe(true);
    expect(areValidItemAssignees(lockedUsers, [
      { mainAssigneeId: "intern", assistantAssigneeId: null },
    ])).toBe(false);
    expect(areValidItemAssignees(lockedUsers, [
      { mainAssigneeId: "technician", assistantAssigneeId: "store" },
    ])).toBe(false);
    expect(areValidItemAssignees(lockedUsers, [
      { mainAssigneeId: null, assistantAssigneeId: "intern" },
    ])).toBe(false);
  });

  it("rejects inactive users, inactive roles, and roles outside the assignment allowlist", async () => {
    const userRows = new Map([
      ["suspended", {
        id: "suspended",
        displayName: "Suspended",
        isActive: 0,
        suspendedAt: "2026-01-01",
        deletedAt: null,
        roleId: "active-role",
      }],
      ["inactive-role-user", {
        id: "inactive-role-user",
        displayName: "Inactive role",
        isActive: 1,
        suspendedAt: null,
        deletedAt: null,
        roleId: "inactive-role",
      }],
      ["deleted-user", {
        id: "deleted-user",
        displayName: "Deleted",
        isActive: 1,
        suspendedAt: null,
        deletedAt: "2026-01-01",
        roleId: "active-role",
      }],
      ["store-user", {
        id: "store-user",
        displayName: "Store",
        isActive: 1,
        suspendedAt: null,
        deletedAt: null,
        roleId: "store-role",
      }],
    ]);
    const roleRows = new Map([
      ["active-role", { id: "active-role", code: "technician", isActive: 1 }],
      ["inactive-role", { id: "inactive-role", code: "head_technician", isActive: 0 }],
      ["store-role", { id: "store-role", code: "store", isActive: 1 }],
    ]);
    const execute = vi.fn(async (query: string, values: string[]) => {
      const id = values[0].toLowerCase();
      if (query.includes("FROM users WHERE id=? FOR UPDATE")) {
        return [[userRows.get(id)].filter(Boolean), []];
      }
      if (query.includes("FROM roles WHERE id=? FOR UPDATE")) {
        return [[roleRows.get(id)].filter(Boolean), []];
      }
      return [[], []];
    });
    const connection = { execute } as unknown as PoolConnection;

    await expect(validateItemAssignees(connection, [
      { mainAssigneeId: "suspended", assistantAssigneeId: null },
      { mainAssigneeId: "inactive-role-user", assistantAssigneeId: null },
      { mainAssigneeId: "deleted-user", assistantAssigneeId: null },
      { mainAssigneeId: "store-user", assistantAssigneeId: null },
    ])).resolves.toBe(false);
  });
});
