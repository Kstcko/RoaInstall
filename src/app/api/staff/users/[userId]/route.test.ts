import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getDatabase: vi.fn(),
  connection: {
    beginTransaction: vi.fn(),
    execute: vi.fn(),
    commit: vi.fn(),
    rollback: vi.fn(),
    release: vi.fn(),
  },
  requirePermission: vi.fn(),
  writeAuditLog: vi.fn(),
  validateCsrfToken: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/lib/permissions", () => ({ requirePermission: mocks.requirePermission }));
vi.mock("@/lib/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/csrf", () => ({ validateCsrfToken: mocks.validateCsrfToken }));

const actorId = "22222222-2222-4222-8222-222222222222";
const targetId = "33333333-3333-4333-8333-333333333333";

describe("PATCH /api/staff/users/[userId] administrator safeguards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "admin" });
    mocks.getDatabase.mockReturnValue({ getConnection: vi.fn(async () => mocks.connection) });
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.writeAuditLog.mockResolvedValue(undefined);
    mocks.validateCsrfToken.mockResolvedValue(true);
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT u.role_id AS roleId")) {
        return [[{
          roleId: "admin-role-id",
          email: "admin@example.test",
          active: 1,
          suspendedAt: null,
          deletedAt: null,
          role: "admin",
        }], []];
      }
      if (query.includes("SELECT id FROM roles WHERE code='admin' FOR UPDATE")) {
        return [[{ id: "admin-role-id" }], []];
      }
      if (query.includes("SELECT u.id FROM users u JOIN roles r")) {
        return [[{ id: targetId }], []];
      }
      return [{ affectedRows: 1 }, []];
    });
  });

  it("prevents suspending the last active administrator under a row lock", async () => {
    const { PATCH } = await import("@/app/api/staff/users/[userId]/route");
    const response = await PATCH(new Request(`http://localhost/api/staff/users/${targetId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active: false, suspensionReason: "No longer active" }),
    }), { params: Promise.resolve({ userId: targetId }) });

    expect(response.status).toBe(409);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("AND r.is_active=1 AND r.code='admin' FOR UPDATE"),
    );
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });
});
