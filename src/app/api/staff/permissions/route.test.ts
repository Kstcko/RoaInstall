import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getDatabase: vi.fn(),
  execute: vi.fn(),
  getConnection: vi.fn(),
  connection: {
    beginTransaction: vi.fn(),
    execute: vi.fn(),
    commit: vi.fn(),
    rollback: vi.fn(),
    release: vi.fn(),
  },
  writeAuditLog: vi.fn(),
  validateCsrfToken: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/lib/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/csrf", () => ({ validateCsrfToken: mocks.validateCsrfToken }));

const adminId = "22222222-2222-4222-8222-222222222222";

describe("/api/staff/permissions role policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: adminId, role: "admin" });
    mocks.getDatabase.mockReturnValue({
      execute: mocks.execute,
      getConnection: mocks.getConnection,
    });
    mocks.getConnection.mockResolvedValue(mocks.connection);
    mocks.writeAuditLog.mockResolvedValue(undefined);
    mocks.validateCsrfToken.mockResolvedValue(true);
  });

  it("returns effective permissions rather than unsafe stored grants", async () => {
    mocks.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT code,name FROM roles")) {
        return [[{ code: "intern", name: "Intern" }, { code: "unrecognized", name: "Unknown" }], []];
      }
      if (query.includes("SELECT code,name FROM permissions")) {
        return [
          [
            { code: "jobs.view" },
            { code: "jobs.change_status" },
            { code: "progress.view" },
            { code: "progress.create" },
          ],
          [],
        ];
      }
      return [[
        { roleCode: "intern", permissionCode: "jobs.view", allowed: 1 },
        { roleCode: "intern", permissionCode: "jobs.change_status", allowed: 1 },
        { roleCode: "intern", permissionCode: "progress.view", allowed: 0 },
        { roleCode: "intern", permissionCode: "progress.create", allowed: 1 },
        { roleCode: "unrecognized", permissionCode: "jobs.view", allowed: 1 },
      ], []];
    });
    const { GET } = await import("@/app/api/staff/permissions/route");

    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      roles: [{ code: "intern" }],
      grants: [
        { roleCode: "intern", permissionCode: "jobs.view", allowed: true },
        { roleCode: "intern", permissionCode: "jobs.change_status", allowed: false },
        { roleCode: "intern", permissionCode: "progress.view", allowed: true },
        { roleCode: "intern", permissionCode: "progress.create", allowed: false },
      ],
    });
  });

  it("rejects configuring a forbidden write permission for Intern", async () => {
    mocks.connection.execute
      .mockResolvedValueOnce([[{ id: "intern-role" }], []])
      .mockResolvedValueOnce([[
        { id: "permission-view", code: "jobs.view" },
        { id: "permission-create-progress", code: "progress.create" },
      ], []]);
    const { PATCH } = await import("@/app/api/staff/permissions/route");

    const response = await PATCH(new Request("http://localhost/api/staff/permissions", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roleCode: "intern", permissions: ["jobs.view", "progress.create"] }),
    }));

    expect(response.status).toBe(409);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO role_permissions"),
      expect.any(Array),
    );
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("allows Admin to configure the Technician assignment permission", async () => {
    mocks.connection.execute
      .mockResolvedValueOnce([[{ id: "technician-role" }], []])
      .mockResolvedValueOnce([[
        { id: "permission-view", code: "jobs.view" },
        { id: "permission-assign", code: "jobs.assign_supervisor" },
      ], []]);
    const { PATCH } = await import("@/app/api/staff/permissions/route");

    const response = await PATCH(new Request("http://localhost/api/staff/permissions", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        roleCode: "technician",
        permissions: ["jobs.view", "jobs.assign_supervisor"],
      }),
    }));

    expect(response.status).toBe(200);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO role_permissions"),
      ["technician-role", "permission-assign", true],
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });
});
