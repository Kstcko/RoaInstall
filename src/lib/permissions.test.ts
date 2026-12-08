import { describe, it, expect, vi } from "vitest";

const mocks = vi.hoisted(() => ({ execute: vi.fn() }));

// ไม่ต้องเชื่อมฐานข้อมูลจริงในชุดนี้
vi.mock("@/lib/db", () => ({ getDatabase: () => ({ execute: mocks.execute }) }));

import {
  canAssignSupervisor,
  hasPermission,
  resolvePermissions,
  type PermissionCode,
  type RoleCode,
} from "@/lib/permissions";

describe("resolvePermissions", () => {
  it("preserves permissions for legacy and planned supported roles", () => {
    const supportedRoles: RoleCode[] = [
      "admin",
      "store",
      "user",
      "head_technician",
      "technician",
      "intern",
    ];

    for (const role of supportedRoles) {
      expect(resolvePermissions(role, [
        { role, code: "jobs.view", allowed: 1 },
      ])).toContain("jobs.view");
    }

    expect(resolvePermissions("store", [
      { role: "store", code: "users.manage", allowed: 0 },
    ])).toEqual([]);
  });

  it("denies unknown roles both with and without existing grants", () => {
    expect(resolvePermissions("unrecognized", [])).toEqual([]);
    expect(resolvePermissions("unrecognized", [
      { role: "unrecognized", code: "users.manage", allowed: 1 },
    ])).toEqual([]);
  });

  it("keeps every defined permission available to administrators", () => {
    const permissions = [
      { role: "admin", code: "users.manage" as PermissionCode, allowed: 0 },
      { role: "admin", code: "jobs.view" as PermissionCode, allowed: null },
    ];
    expect(resolvePermissions("admin", permissions)).toEqual(["users.manage", "jobs.view"]);
  });
});

describe("hasPermission", () => {
  it("filters authorization queries to supported roles", async () => {
    mocks.execute.mockResolvedValueOnce([[], []]);

    await expect(hasPermission("user-id", "jobs.view")).resolves.toBe(false);

    const [query, values] = mocks.execute.mock.calls[0] as [string, unknown[]];
    expect(query).toContain("r.code IN (?,?,?,?,?,?)");
    expect(values.slice(2)).toEqual([
      "admin",
      "store",
      "user",
      "head_technician",
      "technician",
      "intern",
    ]);
  });
});

describe("canAssignSupervisor", () => {
  it("อนุญาตเฉพาะ head_technician เท่านั้น", () => {
    expect(canAssignSupervisor("head_technician")).toBe(true);
  });

  it("ห้าม admin, store, user และค่าว่าง มอบหมายหัวหน้าช่าง", () => {
    expect(canAssignSupervisor("admin")).toBe(false);
    expect(canAssignSupervisor("store")).toBe(false);
    expect(canAssignSupervisor("user")).toBe(false);
    expect(canAssignSupervisor("")).toBe(false);
    expect(canAssignSupervisor("unknown")).toBe(false);
  });
});