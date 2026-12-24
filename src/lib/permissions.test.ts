import { beforeEach, describe, it, expect, vi } from "vitest";

const mocks = vi.hoisted(() => ({ execute: vi.fn() }));

// ไม่ต้องเชื่อมฐานข้อมูลจริงในชุดนี้
vi.mock("@/lib/db", () => ({ getDatabase: () => ({ execute: mocks.execute }) }));

import {
  ASSIGNABLE_ASSISTANT_ROLE_CODES,
  ASSIGNABLE_ROLE_CODES,
  canAssignSupervisor,
  getUserPermissions,
  hasPermission,
  isAssignableAssistantRoleCode,
  isAssignableRoleCode,
  isPermissionAllowedForRole,
  isPermissionOverrideAllowedForRole,
  isRolePermissionGrantedByDefault,
  resolvePermissions,
  type PermissionCode,
  type RoleCode,
} from "@/lib/permissions";

beforeEach(() => {
  mocks.execute.mockReset();
});

describe("resolvePermissions", () => {
  const internWritePermissions: PermissionCode[] = [
    "jobs.create",
    "jobs.update",
    "jobs.delete",
    "jobs.change_status",
    "jobs.assign_supervisor",
    "trash.restore",
    "trash.permanent_delete",
    "users.manage",
    "progress.create",
    "progress.update",
    "progress.delete",
    "progress.restore",
    "progress.change_status",
  ];
  const userWritePermissions: PermissionCode[] = [
    "jobs.create",
    "jobs.update",
    "jobs.delete",
    "jobs.change_status",
    "jobs.assign_supervisor",
    "trash.restore",
    "trash.permanent_delete",
    "users.manage",
    "progress.create",
    "progress.update",
    "progress.delete",
    "progress.restore",
    "progress.change_status",
  ];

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

  it.each([
    "admin",
    "store",
    "user",
    "head_technician",
    "technician",
    "intern",
  ] as const)("does not add write permissions when %s receives jobs.view", (role) => {
    const withoutView = resolvePermissions(role, []);
    const withView = resolvePermissions(role, [
      { role, code: "jobs.view", allowed: 1 },
    ]);

    expect(withView).toContain("jobs.view");
    expect(withView.filter((permission) => permission !== "jobs.view"))
      .toEqual(withoutView.filter((permission) => permission !== "jobs.view"));
  });

  it("denies unknown roles both with and without existing grants", () => {
    expect(resolvePermissions("unrecognized", [])).toEqual([]);
    expect(resolvePermissions("unrecognized", [
      { role: "unrecognized", code: "users.manage", allowed: 1 },
    ])).toEqual([]);
  });

  it("grants Intern jobs.view by default so an assigned Assistant Intern can open Reports", () => {
    expect(resolvePermissions("intern", [])).toEqual(
      expect.arrayContaining(["jobs.view", "progress.view"]),
    );
  });

  it("preserves administrator system permissions while hard-denying technical operations", () => {
    const permissions = [
      { role: "admin", code: "users.manage" as PermissionCode, allowed: 0, overrideAllowed: 0 },
      { role: "admin", code: "jobs.view" as PermissionCode, allowed: null, overrideAllowed: 0 },
    ];
    expect(resolvePermissions("admin", permissions)).toEqual(["progress.view", "users.manage", "jobs.view"]);
  });

  it("applies server-enforced role policies while preserving legacy user grants", () => {
    expect(resolvePermissions("head_technician", [
      { role: "head_technician", code: "jobs.view", allowed: 1 },
      { role: "head_technician", code: "jobs.change_status", allowed: 1 },
      { role: "head_technician", code: "trash.restore", allowed: 1 },
      { role: "head_technician", code: "jobs.delete", allowed: 1 },
    ])).toEqual([
      "progress.view",
      "progress.create",
      "progress.update",
      "progress.delete",
      "progress.restore",
      "progress.change_status",
      "jobs.view",
      "jobs.change_status",
    ]);

    expect(resolvePermissions("technician", [
      { role: "technician", code: "jobs.view", allowed: 1 },
      { role: "technician", code: "jobs.change_status", allowed: 1 },
      { role: "technician", code: "jobs.update", allowed: 1 },
      { role: "technician", code: "jobs.assign_supervisor", allowed: 1 },
    ])).toEqual([
      "jobs.view",
      "jobs.assign_supervisor",
      "progress.view",
      "progress.create",
      "progress.update",
      "progress.delete",
      "progress.restore",
      "progress.change_status",
      "jobs.change_status",
    ]);

    expect(resolvePermissions("intern", [
      { role: "intern", code: "dashboard.view", allowed: 1 },
      { role: "intern", code: "jobs.view", allowed: 1 },
      { role: "intern", code: "jobs.change_status", allowed: 1 },
      { role: "intern", code: "trash.view", allowed: 1 },
      { role: "intern", code: "progress.create", allowed: 1 },
      { role: "intern", code: "progress.change_status", allowed: 1 },
    ])).toEqual(["jobs.view", "progress.view", "dashboard.view"]);

    expect(resolvePermissions("store", [
      { role: "store", code: "jobs.update", allowed: 1 },
      { role: "store", code: "trash.restore", allowed: 1 },
      { role: "store", code: "users.manage", allowed: 1 },
    ])).toEqual(["jobs.update", "trash.restore"]);

    expect(resolvePermissions("user", [
      { role: "user", code: "jobs.change_status", allowed: 1 },
      { role: "user", code: "jobs.view", allowed: 1 },
    ])).toEqual(["jobs.view"]);
  });

  it("does not allow unsupported or restricted roles to receive permissions", () => {
    expect(isPermissionAllowedForRole("unknown", "jobs.view")).toBe(false);
    expect(isPermissionAllowedForRole("intern", "jobs.update")).toBe(false);
    expect(isPermissionAllowedForRole("intern", "progress.restore")).toBe(false);
    expect(isPermissionAllowedForRole("technician", "jobs.change_status")).toBe(true);
    expect(isPermissionAllowedForRole("technician", "jobs.assign_supervisor")).toBe(true);
    expect(isPermissionAllowedForRole("admin", "jobs.assign_supervisor")).toBe(false);
    expect(isPermissionAllowedForRole("technician", "progress.delete")).toBe(true);
    expect(isPermissionAllowedForRole("technician", "progress.restore")).toBe(true);
    expect(isPermissionAllowedForRole("head_technician", "trash.view")).toBe(false);
    expect(isPermissionAllowedForRole("store", "trash.restore")).toBe(true);
  });

  it("defaults Progress permissions only for roles allowed by the confirmed policy", () => {
    expect(resolvePermissions("admin", [])).toEqual(["progress.view"]);
    expect(resolvePermissions("head_technician", [])).toEqual([
      "progress.view", "progress.create", "progress.update",
      "progress.delete", "progress.restore", "progress.change_status",
    ]);
    expect(resolvePermissions("technician", [])).toEqual([
      "jobs.view",
      "jobs.assign_supervisor",
      "progress.view", "progress.create", "progress.update",
      "progress.delete", "progress.restore", "progress.change_status", "jobs.change_status",
    ]);
    expect(isRolePermissionGrantedByDefault("technician", "jobs.view")).toBe(true);
    expect(isRolePermissionGrantedByDefault("technician", "jobs.update")).toBe(false);
    expect(resolvePermissions("intern", [])).toEqual(["jobs.view", "progress.view"]);
    expect(resolvePermissions("store", [])).toEqual([]);
    expect(resolvePermissions("user", [])).toEqual([]);
    expect(isRolePermissionGrantedByDefault("store", "progress.create")).toBe(false);
    expect(isRolePermissionGrantedByDefault("user", "progress.create")).toBe(false);
  });

  it("applies User Allow when the Role has no grant", () => {
    expect(resolvePermissions("store", [
      { role: "store", code: "jobs.update", allowed: 0, overrideAllowed: 1 },
    ])).toEqual(["jobs.update"]);
  });

  it.each(userWritePermissions)(
    "hard-denies User write permission %s with Role Grant and User Allow",
    (code) => {
      expect(resolvePermissions("user", [
        { role: "user", code, allowed: 1, overrideAllowed: 1 },
      ])).not.toContain(code);
      expect(isPermissionAllowedForRole("user", code)).toBe(false);
      expect(isPermissionOverrideAllowedForRole("user", code)).toBe(false);
    },
  );

  it("preserves User read permissions", () => {
    expect(resolvePermissions("user", [
      { role: "user", code: "dashboard.view", allowed: 1 },
      { role: "user", code: "jobs.view", allowed: 1 },
      { role: "user", code: "progress.view", allowed: 1 },
    ])).toEqual(["dashboard.view", "jobs.view", "progress.view"]);
  });

  it("allows Technician status and Progress operations but not SO/item detail edits", () => {
    expect(resolvePermissions("technician", [
      { role: "technician", code: "progress.delete", allowed: 0, overrideAllowed: 1 },
      { role: "technician", code: "progress.restore", allowed: 0, overrideAllowed: 1 },
      { role: "technician", code: "jobs.update", allowed: 0, overrideAllowed: 1 },
      { role: "technician", code: "jobs.change_status", allowed: 0, overrideAllowed: 1 },
    ])).toEqual([
      "jobs.view",
      "jobs.assign_supervisor",
      "progress.view",
      "progress.create",
      "progress.update",
      "progress.delete",
      "progress.restore",
      "progress.change_status",
      "jobs.change_status",
    ]);
    expect(isPermissionOverrideAllowedForRole("technician", "jobs.update")).toBe(false);
    expect(isPermissionOverrideAllowedForRole("technician", "jobs.change_status")).toBe(true);
    expect(isPermissionOverrideAllowedForRole("technician", "progress.delete")).toBe(true);
    expect(isPermissionOverrideAllowedForRole("technician", "progress.restore")).toBe(true);
    expect(isPermissionOverrideAllowedForRole("intern", "jobs.update")).toBe(false);
  });

  it("Hard Deny prevents Head Technician Trash grants and User Allows", () => {
    const trashPermissions: PermissionCode[] = [
      "jobs.delete",
      "trash.view",
      "trash.restore",
      "trash.permanent_delete",
    ];
    for (const code of trashPermissions) {
      expect(resolvePermissions("head_technician", [
        { role: "head_technician", code, allowed: 1, overrideAllowed: 1 },
      ])).not.toContain(code);
      expect(isPermissionOverrideAllowedForRole("head_technician", code)).toBe(false);
      expect(isPermissionAllowedForRole("head_technician", code)).toBe(false);
    }
  });

  it.each([
    { source: "no grant", allowed: 0, overrideAllowed: null },
    { source: "role grant", allowed: 1, overrideAllowed: null },
    { source: "User Allow", allowed: 0, overrideAllowed: 1 },
  ])("Hard Deny blocks Head Technician SO updates with $source", ({ allowed, overrideAllowed }) => {
    expect(resolvePermissions("head_technician", [
      { role: "head_technician", code: "jobs.update", allowed, overrideAllowed },
    ])).not.toContain("jobs.update");
    expect(isPermissionAllowedForRole("head_technician", "jobs.update")).toBe(false);
    expect(isPermissionOverrideAllowedForRole("head_technician", "jobs.update")).toBe(false);
  });

  it("applies User Deny before a Role grant or a conflicting User Allow", () => {
    expect(resolvePermissions("store", [
      { role: "store", code: "jobs.update", allowed: 1, overrideAllowed: 0 },
    ])).toEqual([]);
    expect(resolvePermissions("store", [
      { role: "store", code: "jobs.update", allowed: 1, overrideAllowed: 1 },
      { role: "store", code: "jobs.update", allowed: 1, overrideAllowed: 0 },
    ])).toEqual([]);
    expect(resolvePermissions("technician", [
      { role: "technician", code: "jobs.assign_supervisor", allowed: 1, overrideAllowed: 0 },
    ])).not.toContain("jobs.assign_supervisor");
  });

  it("does not allow Intern User Allow to bypass a write Hard Deny", () => {
    expect(resolvePermissions("intern", [
      { role: "intern", code: "progress.create", allowed: 1, overrideAllowed: 1 },
      { role: "intern", code: "jobs.update", allowed: 1, overrideAllowed: 1 },
      { role: "intern", code: "progress.view", allowed: 0, overrideAllowed: null },
    ])).toEqual(["jobs.view", "progress.view"]);
  });

  it.each(["admin", "store", "user"] as const)(
    "hard-denies %s technical operations despite Role Grants and User Allows",
    (role) => {
      const deniedPermissions: PermissionCode[] = [
        "jobs.change_status",
        ...(role === "admin" ? ["jobs.assign_supervisor" as const] : []),
        "progress.create",
        "progress.update",
        "progress.delete",
        "progress.restore",
        "progress.change_status",
      ];
      const rows = [
        ...deniedPermissions.map((code) => ({
          role,
          code,
          allowed: 1,
          overrideAllowed: 1,
        })),
      ];

      expect(resolvePermissions(role, rows)).toEqual(role === "admin" ? ["progress.view"] : []);
      for (const code of deniedPermissions) {
        expect(isPermissionAllowedForRole(role, code)).toBe(false);
        expect(isPermissionOverrideAllowedForRole(role, code)).toBe(false);
      }
    },
  );

  it.each([
    { source: "role grant", allowed: 1, overrideAllowed: null },
    { source: "User Allow", allowed: 0, overrideAllowed: 1 },
  ])("denies Head Technician jobs.update from hasPermission with $source", async ({ allowed, overrideAllowed }) => {
    mocks.execute.mockResolvedValueOnce([[
      { role: "head_technician", allowed, overrideAllowed },
    ], []]);

    await expect(hasPermission("user-id", "jobs.update")).resolves.toBe(false);
  });

  it.each(internWritePermissions)(
    "hard-denies Intern write permission %s with Role Grant and User Allow",
    (code) => {
      expect(resolvePermissions("intern", [
        { role: "intern", code, allowed: 1, overrideAllowed: 1 },
      ])).not.toContain(code);
      expect(isPermissionAllowedForRole("intern", code)).toBe(false);
    },
  );

  it("preserves Intern read permissions while denying unlisted permissions", () => {
    expect(isPermissionAllowedForRole("intern", "dashboard.view")).toBe(true);
    expect(isPermissionAllowedForRole("intern", "jobs.view")).toBe(true);
    expect(isPermissionAllowedForRole("intern", "progress.view")).toBe(true);
    expect(isPermissionAllowedForRole("intern", "trash.view")).toBe(false);
  });

  it("applies the distinct Main and Assistant role allowlists", () => {
    expect(ASSIGNABLE_ROLE_CODES).toEqual(["head_technician", "technician"]);
    expect(ASSIGNABLE_ASSISTANT_ROLE_CODES).toEqual(["head_technician", "technician", "intern"]);
    expect(isAssignableRoleCode("head_technician")).toBe(true);
    expect(isAssignableRoleCode("technician")).toBe(true);
    expect(isAssignableRoleCode("intern")).toBe(false);
    expect(isAssignableAssistantRoleCode("head_technician")).toBe(true);
    expect(isAssignableAssistantRoleCode("technician")).toBe(true);
    expect(isAssignableAssistantRoleCode("intern")).toBe(true);
    expect(isAssignableAssistantRoleCode("admin")).toBe(false);
    expect(isAssignableAssistantRoleCode("store")).toBe(false);
    expect(isAssignableAssistantRoleCode("user")).toBe(false);
    expect(isAssignableRoleCode("admin")).toBe(false);
    expect(isAssignableRoleCode("store")).toBe(false);
    expect(isAssignableRoleCode("intern")).toBe(false);
    expect(isAssignableRoleCode("user")).toBe(false);
  });
});

describe("hasPermission", () => {
  it.each([
    "jobs.create",
    "jobs.update",
    "jobs.delete",
    "jobs.change_status",
    "jobs.assign_supervisor",
    "trash.restore",
    "trash.permanent_delete",
    "users.manage",
    "progress.create",
    "progress.update",
    "progress.delete",
    "progress.restore",
    "progress.change_status",
  ] as PermissionCode[])("ignores User grants and overrides for %s", async (permission) => {
    mocks.execute.mockResolvedValueOnce([[
      { role: "user", allowed: 1, overrideAllowed: 1 },
    ], []]);

    await expect(hasPermission("user-id", permission)).resolves.toBe(false);
  });

  it("keeps effective permissions consistent when a known permission is missing from the catalog", async () => {
    mocks.execute
      .mockResolvedValueOnce([[
        { role: "technician", code: null, allowed: null, overrideAllowed: null },
      ], []])
      .mockResolvedValueOnce([[
        { role: "technician", allowed: 0, overrideAllowed: null },
      ], []]);

    const effectivePermissions = await getUserPermissions("user-id");
    const allowed = await hasPermission("user-id", "progress.create");

    expect(effectivePermissions).toContain("progress.create");
    expect(allowed).toBe(effectivePermissions.includes("progress.create"));
  });

  it("does not grant a non-default missing catalog permission to Store", async () => {
    mocks.execute
      .mockResolvedValueOnce([[
        { role: "store", code: null, allowed: null, overrideAllowed: null },
      ], []])
      .mockResolvedValueOnce([[
        { role: "store", allowed: 0, overrideAllowed: null },
      ], []]);

    const effectivePermissions = await getUserPermissions("user-id");
    const allowed = await hasPermission("user-id", "jobs.update");

    expect(effectivePermissions).not.toContain("jobs.update");
    expect(allowed).toBe(effectivePermissions.includes("jobs.update"));
  });

  it("preserves Admin access to a known permission missing from the catalog", async () => {
    mocks.execute
      .mockResolvedValueOnce([[
        { role: "admin", code: null, allowed: null, overrideAllowed: null },
      ], []])
      .mockResolvedValueOnce([[
        { role: "admin", allowed: 0, overrideAllowed: 0 },
      ], []]);

    const effectivePermissions = await getUserPermissions("user-id");
    const allowed = await hasPermission("user-id", "jobs.view");

    expect(effectivePermissions).toContain("jobs.view");
    expect(allowed).toBe(true);
    expect(allowed).toBe(effectivePermissions.includes("jobs.view"));
  });

  it("filters authorization queries to supported roles", async () => {
    mocks.execute.mockResolvedValueOnce([[{ role: "technician", allowed: 1 }], []]);

    await expect(hasPermission("user-id", "jobs.update")).resolves.toBe(false);

    const [query, values] = mocks.execute.mock.calls[0] as [string, unknown[]];
    expect(query).toContain("r.code IN (?,?,?,?,?,?)");
    expect(query).toContain("COALESCE(rp.allowed,0) AS allowed");
    expect(query).toContain("LEFT JOIN permissions p ON p.code = ?");
    expect(values.slice(2)).toEqual([
      "admin",
      "store",
      "user",
      "head_technician",
      "technician",
      "intern",
    ]);
  });

  it("allows Technician item-status permission while SO status remains route-restricted", async () => {
    mocks.execute.mockResolvedValueOnce([[{ role: "technician", allowed: 1 }], []]);
    await expect(hasPermission("user-id", "jobs.change_status")).resolves.toBe(true);

    mocks.execute.mockResolvedValueOnce([[{ role: "intern", allowed: 1 }], []]);
    await expect(hasPermission("user-id", "jobs.change_status")).resolves.toBe(false);
  });

  it("enforces Progress defaults and hard denials even when grants disagree", async () => {
    mocks.execute.mockResolvedValueOnce([[{ role: "technician", allowed: 0 }], []]);
    await expect(hasPermission("user-id", "progress.create")).resolves.toBe(true);

    mocks.execute.mockResolvedValueOnce([[{ role: "technician", allowed: 1 }], []]);
    await expect(hasPermission("user-id", "progress.delete")).resolves.toBe(true);

    mocks.execute.mockResolvedValueOnce([[{ role: "intern", allowed: 1 }], []]);
    await expect(hasPermission("user-id", "progress.change_status")).resolves.toBe(false);

    mocks.execute.mockResolvedValueOnce([[{ role: "store", allowed: 1 }], []]);
    await expect(hasPermission("user-id", "progress.create")).resolves.toBe(false);

    mocks.execute.mockResolvedValueOnce([[{ role: "user", allowed: 0 }], []]);
    await expect(hasPermission("user-id", "progress.create")).resolves.toBe(false);
  });

  it("uses User Allow and User Deny with the approved precedence", async () => {
    mocks.execute
      .mockResolvedValueOnce([[{ role: "store", allowed: 0, overrideAllowed: 1 }], []])
      .mockResolvedValueOnce([[{ role: "store", allowed: 1, overrideAllowed: 0 }], []]);

    await expect(hasPermission("user-id", "jobs.update")).resolves.toBe(true);
    await expect(hasPermission("user-id", "jobs.update")).resolves.toBe(false);

    const [query, values] = mocks.execute.mock.calls[0] as [string, unknown[]];
    expect(query).toContain("LEFT JOIN user_permission_overrides upo ON upo.user_id = u.id AND upo.permission_id = p.id");
    expect(values.slice(0, 2)).toEqual(["jobs.update", "user-id"]);
  });

  it("does not let an Intern User Allow bypass a write Hard Deny", async () => {
    mocks.execute.mockResolvedValueOnce([[
      { role: "intern", allowed: 1, overrideAllowed: 1 },
    ], []]);

    await expect(hasPermission("user-id", "progress.create")).resolves.toBe(false);
  });

  it("hard-denies Store assignment even when User Allow is returned", async () => {
    mocks.execute
      .mockResolvedValueOnce([[
        { role: "store", code: "jobs.assign_supervisor", allowed: 0, overrideAllowed: 1 },
      ], []])
      .mockResolvedValueOnce([[
        { role: "store", allowed: 0, overrideAllowed: 1 },
      ], []]);

    const effectivePermissions = await getUserPermissions("user-id");
    const allowed = await hasPermission("user-id", "jobs.assign_supervisor");

    expect(effectivePermissions).not.toContain("jobs.assign_supervisor");
    expect(allowed).toBe(false);
    expect(allowed).toBe(effectivePermissions.includes("jobs.assign_supervisor"));
  });

  it("keeps Admin access when User Deny or User Allow rows exist", async () => {
    mocks.execute
      .mockResolvedValueOnce([[{ role: "admin", allowed: 0, overrideAllowed: 0 }], []])
      .mockResolvedValueOnce([[{ role: "admin", allowed: 0, overrideAllowed: 1 }], []]);

    await expect(hasPermission("user-id", "jobs.view")).resolves.toBe(true);
    await expect(hasPermission("user-id", "jobs.view")).resolves.toBe(true);
  });

  it.each([
    { state: "pending", roleAllowed: 1, overrideAllowed: null, expected: true },
    { state: "approved allow", roleAllowed: 0, overrideAllowed: 1, expected: true },
    { state: "revoked", roleAllowed: 0, overrideAllowed: null, expected: false },
    { state: "revoked_at set", roleAllowed: 1, overrideAllowed: null, expected: true },
    { state: "expired", roleAllowed: 0, overrideAllowed: null, expected: false },
    { state: "future expiry", roleAllowed: 0, overrideAllowed: 1, expected: true },
    { state: "no expiry", roleAllowed: 0, overrideAllowed: 1, expected: true },
  ])("resolves the database-projected $state Override state", async ({
    roleAllowed,
    overrideAllowed,
    expected,
  }) => {
    mocks.execute.mockResolvedValueOnce([[
      { role: "store", allowed: roleAllowed, overrideAllowed },
    ], []]);

    await expect(hasPermission("user-id", "jobs.update")).resolves.toBe(expected);
  });

  it("filters Override status, revocation, and expiry using the database clock", async () => {
    mocks.execute.mockResolvedValueOnce([[
      { role: "store", code: "jobs.update", allowed: 0, overrideAllowed: 1 },
    ], []]);

    await expect(getUserPermissions("user-id")).resolves.toEqual(["jobs.update"]);

    const [query, values] = mocks.execute.mock.calls[0] as [string, unknown[]];
    expect(query).toContain("LEFT JOIN user_permission_overrides upo ON upo.user_id = u.id AND upo.permission_id = p.id");
    expect(query).toContain("upo.status='approved'");
    expect(query).toContain("upo.revoked_at IS NULL");
    expect(query).toContain("upo.expires_at IS NULL OR upo.expires_at > UTC_TIMESTAMP(3)");
    expect(values).toEqual(["user-id", "admin", "store", "user", "head_technician", "technician", "intern"]);
  });

  it("propagates Override query errors instead of failing open", async () => {
    mocks.execute.mockRejectedValueOnce(new Error("override query failed"));
    await expect(hasPermission("user-id", "jobs.update")).rejects.toThrow("override query failed");

    mocks.execute.mockRejectedValueOnce(new Error("override query failed"));
    await expect(getUserPermissions("user-id")).rejects.toThrow("override query failed");
  });
});

describe("canAssignSupervisor", () => {
  it("อนุญาต head_technician และ technician เท่านั้น", () => {
    expect(canAssignSupervisor("admin")).toBe(false);
    expect(canAssignSupervisor("head_technician")).toBe(true);
    expect(canAssignSupervisor("technician")).toBe(true);
  });

  it("ห้าม role อื่นและค่าว่างมอบหมายช่าง", () => {
    expect(canAssignSupervisor("store")).toBe(false);
    expect(canAssignSupervisor("user")).toBe(false);
    expect(canAssignSupervisor("")).toBe(false);
    expect(canAssignSupervisor("unknown")).toBe(false);
  });
});