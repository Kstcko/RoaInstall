import type { PoolConnection } from "mysql2/promise";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  hasItemMachineDetailsChanged,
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
});

describe("validateItemAssignees", () => {
  it("requires every selected user to be active, not suspended or deleted, and in an allowed role", async () => {
    const execute = vi.fn().mockResolvedValue([[
      { id: "technician-1" },
    ], []]);
    const connection = { execute } as unknown as PoolConnection;

    await expect(validateItemAssignees(connection, [
      "technician-1",
      "legacy-user-1",
    ])).resolves.toBe(false);

    const [query, values] = execute.mock.calls[0] as [string, string[]];
    expect(query).toContain("u.is_active=1");
    expect(query).toContain("u.suspended_at IS NULL");
    expect(query).toContain("u.deleted_at IS NULL");
    expect(query).toContain("r.is_active=1");
    expect(query).toContain("r.code IN (?,?)");
    expect(values).toEqual(["technician-1", "legacy-user-1", "technician", "user"]);
  });

  it("deduplicates user IDs and accepts a complete set of allowed assignees", async () => {
    const execute = vi.fn().mockResolvedValue([[
      { id: "technician-1" },
    ], []]);
    const connection = { execute } as unknown as PoolConnection;

    await expect(validateItemAssignees(connection, [
      "technician-1",
      "TECHNICIAN-1",
    ])).resolves.toBe(true);

    expect(execute.mock.calls[0][1]).toEqual(["technician-1", "technician", "user"]);
  });
});
