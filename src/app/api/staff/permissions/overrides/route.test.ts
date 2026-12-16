import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getDatabase: vi.fn(),
  execute: vi.fn(),
  getConnection: vi.fn(),
  writeAuditLog: vi.fn(),
  validateCsrfToken: vi.fn(),
  connection: {
    beginTransaction: vi.fn(),
    execute: vi.fn(),
    commit: vi.fn(),
    rollback: vi.fn(),
    release: vi.fn(),
  },
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/lib/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/csrf", () => ({ validateCsrfToken: mocks.validateCsrfToken }));

import { DELETE, GET, PATCH, POST } from "@/app/api/staff/permissions/overrides/route";

const adminId = "22222222-2222-4222-8222-222222222222";
const targetId = "33333333-3333-4333-8333-333333333333";
const overrideId = "44444444-4444-4444-8444-444444444444";
const permissionId = "55555555-5555-4555-8555-555555555555";

function request(method: string, body?: Record<string, unknown>, url = "http://localhost/api/staff/permissions/overrides") {
  return new Request(url, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
}

function activeRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: overrideId,
    userId: targetId,
    permissionId,
    permissionCode: "jobs.update",
    allowed: 1,
    status: "approved",
    reason: "Project responsibility",
    requestedBy: adminId,
    reviewedBy: adminId,
    requestedAt: "2026-12-15 10:00:00.000",
    reviewedAt: "2026-12-15 10:00:00.000",
    expiresAt: null,
    revokedBy: null,
    revokedAt: null,
    ...overrides,
  };
}

describe("/api/staff/permissions/overrides", () => {
  let actorRole: string | null;
  let targetRole: string;
  let override: ReturnType<typeof activeRecord> | null;

  beforeEach(() => {
    vi.clearAllMocks();
    actorRole = "admin";
    targetRole = "store";
    override = null;
    mocks.getCurrentUser.mockImplementation(async () =>
      actorRole ? { id: adminId, role: actorRole } : null);
    mocks.getDatabase.mockReturnValue({
      execute: mocks.execute,
      getConnection: mocks.getConnection,
    });
    mocks.getConnection.mockResolvedValue(mocks.connection);
    mocks.validateCsrfToken.mockResolvedValue(true);
    mocks.writeAuditLog.mockResolvedValue(undefined);
    mocks.execute.mockResolvedValue([[], []]);
    mocks.connection.execute.mockImplementation(async (query: string, values: unknown[] = []) => {
      if (query.includes("FROM users u JOIN roles r") && query.includes("FOR UPDATE")) {
        return values[0] === targetId ? [[{ id: targetId, role: targetRole }], []] : [[], []];
      }
      if (query.includes("SELECT id,code FROM permissions WHERE code=?")) {
        return values[0] === "jobs.update"
          ? [[{ id: permissionId, code: "jobs.update" }], []]
          : [[], []];
      }
      if (query.includes("SELECT UTC_TIMESTAMP(3) AS databaseNow")) {
        return [[{ databaseNow: "2026-12-16 00:00:00.000" }], []];
      }
      if (query.includes("FROM user_permission_overrides o") && query.includes("WHERE o.user_id=?")) {
        return override ? [[override], []] : [[], []];
      }
      if (query.includes("SELECT user_id AS userId FROM user_permission_overrides")) {
        return override && values[0] === overrideId ? [[{ userId: override.userId }], []] : [[], []];
      }
      if (query.includes("FROM user_permission_overrides o") && query.includes("WHERE o.id=? FOR UPDATE")) {
        return override && values[0] === overrideId ? [[override], []] : [[], []];
      }
      if (query.includes("SELECT r.code AS role FROM users u JOIN roles r")) {
        return [[{ role: targetRole }], []];
      }
      if (query.startsWith("INSERT INTO user_permission_overrides")) {
        override = activeRecord({
          id: values[0],
          userId: values[1],
          permissionId: values[2],
          allowed: values[3],
          status: "approved",
          reason: values[4],
          requestedBy: values[5],
          reviewedBy: values[6],
          expiresAt: values[7],
          revokedBy: null,
          revokedAt: null,
        });
      } else if (query.startsWith("UPDATE user_permission_overrides")) {
        if (query.includes("SET allowed=?,status='approved'")) {
          override = activeRecord({
            ...override,
            allowed: values[0],
            reason: values[1],
            requestedBy: values[2],
            reviewedBy: values[3],
            expiresAt: values[4],
            revokedBy: null,
            revokedAt: null,
          });
        } else if (query.includes("SET allowed=?,reason=?")) {
          override = activeRecord({
            ...override,
            allowed: values[0],
            reason: values[1],
            reviewedBy: values[2],
            expiresAt: values[3],
          });
        } else if (query.includes("SET revoked_by=?")) {
          override = activeRecord({ ...override, revokedBy: values[0], revokedAt: "2026-12-16 00:00:00.000" });
        }
      }
      return [{ affectedRows: 1 }, []];
    });
  });

  it("allows Admin to list all Overrides or filter by user_id", async () => {
    mocks.execute.mockResolvedValueOnce([[{ id: overrideId, permissionCode: "jobs.update" }], []]);
    const allResponse = await GET(request("GET"));
    expect(allResponse.status).toBe(200);
    expect((await allResponse.json()).overrides).toHaveLength(1);
    expect(mocks.execute.mock.calls[0][0]).toContain("LEFT JOIN users reviewer");

    mocks.execute.mockResolvedValueOnce([[{ id: overrideId, userId: targetId }], []]);
    const filtered = await GET(request("GET", undefined, `http://localhost/api/staff/permissions/overrides?user_id=${targetId}`));
    expect(filtered.status).toBe(200);
    expect(mocks.execute.mock.calls[1][1]).toEqual([targetId]);
  });

  it("rejects unauthenticated and non-Admin access to listing and mutations", async () => {
    actorRole = null;
    expect((await GET(request("GET"))).status).toBe(401);
    expect((await POST(request("POST", {}))).status).toBe(401);

    actorRole = "technician";
    expect((await GET(request("GET"))).status).toBe(403);
    expect((await POST(request("POST", {}))).status).toBe(403);
    expect((await PATCH(request("PATCH", {}))).status).toBe(403);
    expect((await DELETE(request("DELETE", {}))).status).toBe(403);
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("rejects invalid CSRF for each mutation", async () => {
    mocks.validateCsrfToken.mockResolvedValue(false);
    expect((await POST(request("POST", {
      user_id: targetId, permission_code: "jobs.update", allowed: true, reason: "Needed",
    }))).status).toBe(403);
    expect((await PATCH(request("PATCH", { override_id: overrideId, allowed: false }))).status).toBe(403);
    expect((await DELETE(request("DELETE", { override_id: overrideId }))).status).toBe(403);
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it.each([true, false])("creates an approved Override with allowed=%s and audit in one transaction", async (allowed) => {
    const response = await POST(request("POST", {
      user_id: targetId,
      permission_code: "jobs.update",
      allowed,
      reason: "Temporary responsibility",
      expires_at: "2027-01-01T12:00:00.000Z",
    }));

    expect(response.status).toBe(201);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO user_permission_overrides"),
      [expect.any(String), targetId, permissionId, allowed ? 1 : 0, "Temporary responsibility", adminId, adminId, "2027-01-01 12:00:00.000"],
    );
    expect(mocks.writeAuditLog).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("updates an existing unique-key row instead of inserting a duplicate and explicitly reactivates on POST", async () => {
    override = activeRecord({ revokedAt: "2026-12-15 11:00:00.000", revokedBy: adminId });

    const response = await POST(request("POST", {
      user_id: targetId, permission_code: "jobs.update", allowed: false, reason: "Changed decision",
    }));

    expect(response.status).toBe(201);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("SET allowed=?,status='approved'"),
      [0, "Changed decision", adminId, adminId, null, overrideId],
    );
    expect(mocks.connection.execute.mock.calls.some(([query]) =>
      typeof query === "string" && query.startsWith("INSERT INTO user_permission_overrides"))).toBe(false);
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      mocks.connection,
      adminId,
      "user.permission_override_reactivated",
      "user_permission_override",
      overrideId,
      expect.objectContaining({ oldValue: expect.any(String), newValue: expect.any(String) }),
    );
  });

  it.each([
    { oldAllowed: 1, newAllowed: false },
    { oldAllowed: 0, newAllowed: true },
  ])("changes allowed from $oldAllowed to $newAllowed", async ({ oldAllowed, newAllowed }) => {
    override = activeRecord({ allowed: oldAllowed });
    const response = await PATCH(request("PATCH", { override_id: overrideId, allowed: newAllowed }));

    expect(response.status).toBe(200);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("SET allowed=?,reason=?"),
      [newAllowed ? 1 : 0, "Project responsibility", adminId, null, overrideId],
    );
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      mocks.connection,
      adminId,
      "user.permission_override_updated",
      "user_permission_override",
      overrideId,
      expect.objectContaining({ oldValue: expect.any(String), newValue: expect.any(String) }),
    );
  });

  it("does not reactivate a revoked row through PATCH", async () => {
    override = activeRecord({ revokedAt: "2026-12-15 11:00:00.000" });
    const response = await PATCH(request("PATCH", { override_id: overrideId, allowed: true }));
    expect(response.status).toBe(409);
    expect(mocks.connection.commit).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("revokes without physically deleting and audits old/new values", async () => {
    override = activeRecord();
    const response = await DELETE(request("DELETE", { override_id: overrideId }));

    expect(response.status).toBe(200);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("SET revoked_by=?,revoked_at=?"),
      [adminId, "2026-12-16 00:00:00.000", overrideId],
    );
    expect(mocks.connection.execute.mock.calls.some(([query]) =>
      typeof query === "string" && /^\s*DELETE\s+FROM\s+user_permission_overrides/i.test(query))).toBe(false);
    expect(mocks.writeAuditLog).toHaveBeenCalledOnce();
    const auditDetails = mocks.writeAuditLog.mock.calls[0][5] as { newValue: string };
    expect(JSON.parse(auditDetails.newValue)).toMatchObject({
      revoked_by: adminId,
      revoked_at: "2026-12-16 00:00:00.000",
    });
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("rejects write Overrides for Intern and any Override target that is Admin", async () => {
    targetRole = "intern";
    const internResponse = await POST(request("POST", {
      user_id: targetId, permission_code: "progress.create", allowed: true, reason: "No",
    }));
    expect(internResponse.status).toBe(409);
    expect(mocks.connection.commit).not.toHaveBeenCalled();

    targetRole = "admin";
    const adminResponse = await POST(request("POST", {
      user_id: targetId, permission_code: "jobs.view", allowed: false, reason: "No",
    }));
    expect(adminResponse.status).toBe(409);
  });

  it("rejects Overrides that would bypass Head Trash or Technician machine-edit Hard Deny", async () => {
    targetRole = "head_technician";
    const headResponse = await POST(request("POST", {
      user_id: targetId, permission_code: "trash.restore", allowed: true, reason: "No",
    }));
    expect(headResponse.status).toBe(409);

    targetRole = "technician";
    const technicianResponse = await POST(request("POST", {
      user_id: targetId, permission_code: "jobs.update", allowed: true, reason: "No",
    }));
    expect(technicianResponse.status).toBe(409);
  });

  it("rejects invalid target, Permission, reason, expiry, and expired timestamps", async () => {
    expect((await POST(request("POST", {
      user_id: "bad-id", permission_code: "jobs.update", allowed: true, reason: "Reason",
    }))).status).toBe(400);
    expect((await POST(request("POST", {
      user_id: targetId, permission_code: "unknown.permission", allowed: true, reason: "Reason",
    }))).status).toBe(409);
    expect((await POST(request("POST", {
      user_id: targetId, permission_code: "jobs.update", allowed: true, reason: "  ",
    }))).status).toBe(400);
    expect((await POST(request("POST", {
      user_id: targetId, permission_code: "jobs.update", allowed: true, reason: "Reason",
      expires_at: "not-a-date",
    }))).status).toBe(400);
    expect((await POST(request("POST", {
      user_id: targetId, permission_code: "jobs.update", allowed: true, reason: "Reason",
      expires_at: "2026-12-15T00:00:00.000Z",
    }))).status).toBe(400);
  });

  it("rolls back Override creation when Audit Log insertion fails", async () => {
    mocks.writeAuditLog.mockRejectedValueOnce(new Error("audit failed"));
    const response = await POST(request("POST", {
      user_id: targetId, permission_code: "jobs.update", allowed: true, reason: "Needed",
    }));

    expect(response.status).toBe(503);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });
});
