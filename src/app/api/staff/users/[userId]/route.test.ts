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
  syncJobStatusFromItems: vi.fn(),
  validateCsrfToken: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/lib/permissions", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/permissions")>(),
  requirePermission: mocks.requirePermission,
}));
vi.mock("@/lib/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/job-status", () => ({ syncJobStatusFromItems: mocks.syncJobStatusFromItems }));
vi.mock("@/lib/csrf", () => ({ validateCsrfToken: mocks.validateCsrfToken }));

const actorId = "22222222-2222-4222-8222-222222222222";
const targetId = "33333333-3333-4333-8333-333333333333";
const replacementSupervisorId = "44444444-4444-4444-8444-444444444444";

type CleanupItem = {
  id: string;
  serialNumber: string;
  mainAssigneeId: string | null;
  assistantAssigneeId: string | null;
};

function handleAssignmentUserLocks(
  query: string,
  values: unknown[] | undefined,
  accountRole: string,
  replacementSupervisors: { id: string }[] = [],
) {
  if (query.includes("r.code='head_technician'") && query.includes("ORDER BY u.id")) {
    return [replacementSupervisors, []];
  }
  if (query.includes("SELECT id,display_name AS displayName") && query.includes("FROM users WHERE id=? FOR UPDATE")) {
    const id = String(values?.[0] ?? "");
    const role = id === targetId ? accountRole : "head_technician";
    return [[{
      id,
      displayName: role,
      isActive: 1,
      suspendedAt: null,
      deletedAt: null,
      roleId: `${role}-role-id`,
    }], []];
  }
  if (query.includes("SELECT id,code,is_active AS isActive FROM roles WHERE id=? FOR UPDATE")) {
    const roleId = String(values?.[0] ?? "");
    const role = roleId.replace(/-role-id$/, "");
    return [[{ id: roleId, code: role, isActive: 1 }], []];
  }
  if (query.includes("SELECT email") && query.includes("FROM users WHERE id=? FOR UPDATE")) {
    return [[{ email: "worker@example.test" }], []];
  }
  return null;
}

function mockAssignmentCleanup(options: {
  accountRole: string;
  nextRoleCode?: string;
  supervisedJobs?: { id: string; jobNumber?: string }[];
  replacementSupervisors?: { id: string }[];
  jobStatuses: Record<string, string>;
  itemsByJob: Record<string, CleanupItem[]>;
  assignmentRows?: Record<string, CleanupItem>;
  failOnHistoryInsert?: boolean;
}) {
  const itemsById = new Map(Object.values(options.itemsByJob).flat().map((item) => [item.id, item]));
  mocks.connection.execute.mockImplementation(async (query: string, values?: unknown[]) => {
    const firstValue = String(values?.[0] ?? "");
    const assignmentUserLock = handleAssignmentUserLocks(
      query,
      values,
      options.accountRole,
      options.replacementSupervisors,
    );
    if (assignmentUserLock) return assignmentUserLock;
    if (query.includes("SELECT role_id AS roleId")) {
      return [[{
        roleId: `${options.accountRole}-role-id`,
        email: "worker@example.test",
        active: 1,
        suspendedAt: null,
        deletedAt: null,
      }], []];
    }
    if (query.includes("SELECT code AS role,is_active AS roleActive FROM roles")) {
      return [[{ role: options.accountRole, roleActive: 1 }], []];
    }
    if (query.includes("SELECT id,code FROM roles WHERE code=?")) {
      return [[{ id: `${options.nextRoleCode}-role-id`, code: options.nextRoleCode }], []];
    }
    if (query.includes("FROM install_jobs WHERE supervisor_id=?")) {
      return [(options.supervisedJobs ?? []).map((job) => ({
        id: job.id,
        jobNumber: job.jobNumber ?? job.id,
      })), []];
    }
    if (query.includes("SELECT DISTINCT j.id")) {
      return [[...new Set(Object.keys(options.itemsByJob))].sort().map((id) => ({ id })), []];
    }
    if (query.includes("SELECT id,status FROM install_jobs WHERE id=? AND deleted_at IS NULL FOR UPDATE")) {
      const status = options.jobStatuses[firstValue];
      return [status ? [{ id: firstValue, status }] : [], []];
    }
    if (query.includes("FROM install_job_items i") && query.includes("LEFT JOIN item_assignments ia") && query.includes("FOR UPDATE")) {
      return [options.itemsByJob[firstValue] ?? [], []];
    }
    if (query.includes("FROM item_assignments WHERE item_id=? FOR UPDATE")) {
      const assignment = options.assignmentRows?.[firstValue];
      return [assignment ? [{
        id: `assignment-${firstValue}`,
        mainAssigneeId: assignment.mainAssigneeId,
        assistantAssigneeId: assignment.assistantAssigneeId,
      }] : [], []];
    }
    if (query.includes("SELECT assigned_user_id AS assignedUserId FROM install_job_items WHERE id=?")) {
      return [[{ assignedUserId: itemsById.get(firstValue)?.mainAssigneeId ?? null }], []];
    }
    if (options.failOnHistoryInsert && query.includes("INSERT INTO item_assignment_logs")) {
      throw new Error("assignment history write failed");
    }
    return [{ affectedRows: 1 }, []];
  });
}

describe("PATCH /api/staff/users/[userId] administrator safeguards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "admin" });
    mocks.getDatabase.mockReturnValue({ getConnection: vi.fn(async () => mocks.connection) });
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.writeAuditLog.mockResolvedValue(undefined);
    mocks.syncJobStatusFromItems.mockResolvedValue("progress");
    mocks.validateCsrfToken.mockResolvedValue(true);
    mocks.connection.execute.mockImplementation(async (query: string, values?: unknown[]) => {
      const assignmentUserLock = handleAssignmentUserLocks(query, values, "admin");
      if (assignmentUserLock) return assignmentUserLock;
      if (query.includes("r.code='head_technician'") && query.includes("ORDER BY u.id")) return [[], []];
      if (query.includes("SELECT role_id AS roleId")) {
        return [[{
          roleId: "admin-role-id",
          email: "admin@example.test",
          active: 1,
          suspendedAt: null,
          deletedAt: null,
        }], []];
      }
      if (query.includes("SELECT code AS role,is_active AS roleActive FROM roles")) {
        return [[{ role: "admin", roleActive: 1 }], []];
      }
      if (query.includes("SELECT id FROM roles WHERE code='admin' FOR UPDATE")) {
        return [[{ id: "admin-role-id" }], []];
      }
      if (query.includes("SELECT u.id FROM users u JOIN roles r")) {
        return [[{ id: targetId }], []];
      }
      if (query.includes("FROM install_jobs WHERE supervisor_id=?")) return [[], []];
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

  it.each([
    ["suspend", { active: false, suspensionReason: "No longer active" }],
    ["demote", { role: "store" }],
  ])("rejects %s of a Head Technician when no active replacement supervisor exists", async (_action, change) => {
    mocks.connection.execute.mockImplementation(async (query: string, values?: unknown[]) => {
      const assignmentUserLock = handleAssignmentUserLocks(query, values, "head_technician");
      if (assignmentUserLock) return assignmentUserLock;
      if (query.includes("SELECT role_id AS roleId")) {
        return [[{
          roleId: "head-technician-role",
          email: "head@example.test",
          active: 1,
          suspendedAt: null,
          deletedAt: null,
        }], []];
      }
      if (query.includes("SELECT code AS role,is_active AS roleActive FROM roles")) {
        return [[{ role: "head_technician", roleActive: 1 }], []];
      }
      if (query.includes("SELECT id,code FROM roles WHERE code=? AND is_active=1")) {
        return [[{ id: "store-role", code: "store" }], []];
      }
      if (query.includes("FROM install_jobs WHERE supervisor_id=?")) {
        return [[{ id: "unfinished-job" }], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const { PATCH } = await import("@/app/api/staff/users/[userId]/route");

    const response = await PATCH(new Request(`http://localhost/api/staff/users/${targetId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(change),
    }), { params: Promise.resolve({ userId: targetId }) });

    expect(response.status).toBe(409);
    const lockCall = mocks.connection.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("FROM install_jobs WHERE supervisor_id=?"),
    );
    expect(lockCall?.[0]).toContain("deleted_at IS NULL");
    expect(lockCall?.[0]).toContain("ORDER BY id FOR UPDATE");
    expect(lockCall?.[1]).toEqual([targetId]);
    const userLockIndex = mocks.connection.execute.mock.calls.findIndex(
      ([query]) => typeof query === "string" && query.includes("SELECT id,display_name AS displayName"),
    );
    const roleLockIndex = mocks.connection.execute.mock.calls.findIndex(
      ([query]) => typeof query === "string" &&
        query.includes("SELECT id,code,is_active AS isActive FROM roles WHERE id=? FOR UPDATE"),
    );
    expect(userLockIndex).toBeLessThan(roleLockIndex);
    expect(roleLockIndex).toBeLessThan(lockCall ? mocks.connection.execute.mock.calls.indexOf(lockCall) : -1);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE users SET"),
      expect.anything(),
    );
  });

  it("allows suspending a Head Technician after all supervised SOs are done", async () => {
    mocks.connection.execute.mockImplementation(async (query: string, values?: unknown[]) => {
      const assignmentUserLock = handleAssignmentUserLocks(query, values, "head_technician");
      if (assignmentUserLock) return assignmentUserLock;
      if (query.includes("SELECT role_id AS roleId")) {
        return [[{
          roleId: "head-technician-role",
          email: "head@example.test",
          active: 1,
          suspendedAt: null,
          deletedAt: null,
        }], []];
      }
      if (query.includes("SELECT code AS role,is_active AS roleActive FROM roles")) {
        return [[{ role: "head_technician", roleActive: 1 }], []];
      }
      if (query.includes("FROM install_jobs WHERE supervisor_id=?")) return [[], []];
      if (query.includes("SELECT DISTINCT j.id")) return [[], []];
      return [{ affectedRows: 1 }, []];
    });
    const { PATCH } = await import("@/app/api/staff/users/[userId]/route");

    const response = await PATCH(new Request(`http://localhost/api/staff/users/${targetId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active: false, suspensionReason: "No longer active" }),
    }), { params: Promise.resolve({ userId: targetId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("suspended_at=UTC_TIMESTAMP(3)"),
      expect.any(Array),
    );
  });

  it.each(["technician", "intern"])("allows Admin to change an account Role to %s", async (role) => {
    mocks.connection.execute.mockImplementation(async (query: string, values?: unknown[]) => {
      const assignmentUserLock = handleAssignmentUserLocks(query, values, "user");
      if (assignmentUserLock) return assignmentUserLock;
      if (query.includes("SELECT role_id AS roleId")) {
        return [[{
          roleId: "user-role-id",
          email: "worker@example.test",
          active: 1,
          suspendedAt: null,
          deletedAt: null,
        }], []];
      }
      if (query.includes("SELECT code AS role,is_active AS roleActive FROM roles")) {
        return [[{ role: "user", roleActive: 1 }], []];
      }
      if (query.includes("SELECT id,code FROM roles WHERE code=? AND is_active=1")) {
        return [[{ id: `${role}-role-id`, code: role }], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const { PATCH } = await import("@/app/api/staff/users/[userId]/route");

    const response = await PATCH(new Request(`http://localhost/api/staff/users/${targetId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role }),
    }), { params: Promise.resolve({ userId: targetId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      "SELECT id,code FROM roles WHERE code=? AND is_active=1 LIMIT 1",
      [role],
    );
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE users SET role_id=?"),
      [`${role}-role-id`, targetId],
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("removes Main and Assistant assignments from an active Technician including completed SOs", async () => {
    const mainItem: CleanupItem = {
      id: "item-main",
      serialNumber: "SN-MAIN",
      mainAssigneeId: targetId,
      assistantAssigneeId: "44444444-4444-4444-8444-444444444444",
    };
    const assistantItem: CleanupItem = {
      id: "item-assistant",
      serialNumber: "SN-ASSISTANT",
      mainAssigneeId: "55555555-5555-4555-8555-555555555555",
      assistantAssigneeId: targetId,
    };
    const legacyItem: CleanupItem = {
      id: "item-legacy",
      serialNumber: "SN-LEGACY",
      mainAssigneeId: targetId,
      assistantAssigneeId: null,
    };
    const completedItem: CleanupItem = {
      id: "item-completed",
      serialNumber: "SN-COMPLETED",
      mainAssigneeId: targetId,
      assistantAssigneeId: null,
    };
    mockAssignmentCleanup({
      accountRole: "technician",
      jobStatuses: { "job-a": "progress", "job-b": "waiting", "job-done": "done" },
      itemsByJob: {
        "job-a": [mainItem, assistantItem],
        "job-b": [legacyItem],
        "job-done": [completedItem],
      },
      assignmentRows: {
        [mainItem.id]: mainItem,
        [assistantItem.id]: assistantItem,
        [completedItem.id]: completedItem,
      },
    });
    const { PATCH } = await import("@/app/api/staff/users/[userId]/route");

    const response = await PATCH(new Request(`http://localhost/api/staff/users/${targetId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active: false, suspensionReason: "No longer active" }),
    }), { params: Promise.resolve({ userId: targetId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
    expect(mocks.connection.rollback).not.toHaveBeenCalled();
    const historyCalls = mocks.connection.execute.mock.calls.filter(
      ([query]) => typeof query === "string" && query.includes("INSERT INTO item_assignment_logs"),
    );
    expect(historyCalls).toHaveLength(4);
    expect(new Map(historyCalls.map(([, values]) => [values[2], values[7]])).get("SN-MAIN")).toBe("removed");
    expect(new Map(historyCalls.map(([, values]) => [values[2], values[7]])).get("SN-ASSISTANT")).toBe("updated");
    expect(new Map(historyCalls.map(([, values]) => [values[2], values[7]])).get("SN-LEGACY")).toBe("removed");
    expect(new Map(historyCalls.map(([, values]) => [values[2], values[7]])).get("SN-COMPLETED")).toBe("removed");
    const waitingCalls = mocks.connection.execute.mock.calls.filter(
      ([query]) => typeof query === "string" &&
        query.includes("UPDATE install_job_items SET status='waiting'"),
    );
    expect(waitingCalls).toHaveLength(3);
    expect(waitingCalls.map(([, values]) => values[1]).sort()).toEqual([
      "item-completed",
      "item-legacy",
      "item-main",
    ]);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("AND i.deleted_at IS NULL AND j.deleted_at IS NULL"),
      ["job-a", targetId, targetId],
    );
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("AND i.deleted_at IS NULL AND j.deleted_at IS NULL"),
      ["job-done", targetId, targetId],
    );
  });

  it("removes Main assignments when a Technician is demoted to Intern", async () => {
    const item: CleanupItem = {
      id: "item-demote",
      serialNumber: "SN-DEMOTE",
      mainAssigneeId: targetId,
      assistantAssigneeId: null,
    };
    mockAssignmentCleanup({
      accountRole: "technician",
      nextRoleCode: "intern",
      jobStatuses: { "job-active": "progress" },
      itemsByJob: { "job-active": [item] },
      assignmentRows: { [item.id]: item },
    });
    const { PATCH } = await import("@/app/api/staff/users/[userId]/route");

    const response = await PATCH(new Request(`http://localhost/api/staff/users/${targetId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: "intern" }),
    }), { params: Promise.resolve({ userId: targetId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      "SELECT id,code FROM roles WHERE code=? AND is_active=1 LIMIT 1",
      ["intern"],
    );
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      "DELETE FROM item_assignments WHERE id=?",
      [`assignment-${item.id}`],
    );
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE install_job_items SET status='waiting'"),
      [actorId, item.id],
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("removes Assistant assignments when an Intern is deactivated", async () => {
    const item: CleanupItem = {
      id: "item-intern-assistant",
      serialNumber: "SN-INTERN",
      mainAssigneeId: "55555555-5555-4555-8555-555555555555",
      assistantAssigneeId: targetId,
    };
    mockAssignmentCleanup({
      accountRole: "intern",
      jobStatuses: { "job-active": "progress" },
      itemsByJob: { "job-active": [item] },
      assignmentRows: { [item.id]: item },
    });
    const { PATCH } = await import("@/app/api/staff/users/[userId]/route");

    const response = await PATCH(new Request(`http://localhost/api/staff/users/${targetId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active: false, suspensionReason: "No longer active" }),
    }), { params: Promise.resolve({ userId: targetId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("SET main_assignee_id=?,assistant_assignee_id=?,assigned_by=?"),
      [item.mainAssigneeId, null, actorId, `assignment-${item.id}`],
    );
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE install_job_items SET assigned_user_id=?,updated_by=?"),
      [item.mainAssigneeId, actorId, item.id],
    );
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO item_assignment_logs"),
      expect.arrayContaining([item.id, "SN-INTERN", targetId, null, "updated", actorId]),
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("removes historical Intern Assistant assignments when the account is demoted", async () => {
    const item: CleanupItem = {
      id: "item-intern-demoted",
      serialNumber: "SN-INTERN-DEMOTED",
      mainAssigneeId: "55555555-5555-4555-8555-555555555555",
      assistantAssigneeId: targetId,
    };
    mockAssignmentCleanup({
      accountRole: "intern",
      nextRoleCode: "user",
      jobStatuses: { "job-active": "progress" },
      itemsByJob: { "job-active": [item] },
      assignmentRows: { [item.id]: item },
    });
    const { PATCH } = await import("@/app/api/staff/users/[userId]/route");

    const response = await PATCH(new Request(`http://localhost/api/staff/users/${targetId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: "user" }),
    }), { params: Promise.resolve({ userId: targetId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("SET main_assignee_id=?,assistant_assignee_id=?,assigned_by=?"),
      [item.mainAssigneeId, null, actorId, `assignment-${item.id}`],
    );
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO item_assignment_logs"),
      expect.arrayContaining([item.id, "SN-INTERN-DEMOTED", targetId, null, "updated", actorId]),
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("preserves an Intern's Assistant assignment when the role remains Intern", async () => {
    const item: CleanupItem = {
      id: "item-intern-retained",
      serialNumber: "SN-INTERN-RETAINED",
      mainAssigneeId: "55555555-5555-4555-8555-555555555555",
      assistantAssigneeId: targetId,
    };
    mockAssignmentCleanup({
      accountRole: "intern",
      nextRoleCode: "intern",
      jobStatuses: { "job-active": "progress" },
      itemsByJob: { "job-active": [item] },
      assignmentRows: { [item.id]: item },
    });
    const { PATCH } = await import("@/app/api/staff/users/[userId]/route");

    const response = await PATCH(new Request(`http://localhost/api/staff/users/${targetId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: "intern" }),
    }), { params: Promise.resolve({ userId: targetId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("SET main_assignee_id=?,assistant_assignee_id=?,assigned_by=?"),
      expect.any(Array),
    );
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO item_assignment_logs"),
      expect.any(Array),
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("removes a Technician's Main assignment but preserves their Assistant assignment when demoted to Intern", async () => {
    const mainItem: CleanupItem = {
      id: "item-tech-main",
      serialNumber: "SN-TECH-MAIN",
      mainAssigneeId: targetId,
      assistantAssigneeId: null,
    };
    const assistantItem: CleanupItem = {
      id: "item-tech-assistant",
      serialNumber: "SN-TECH-ASSISTANT",
      mainAssigneeId: "55555555-5555-4555-8555-555555555555",
      assistantAssigneeId: targetId,
    };
    mockAssignmentCleanup({
      accountRole: "technician",
      nextRoleCode: "intern",
      jobStatuses: { "job-active": "progress" },
      itemsByJob: { "job-active": [mainItem, assistantItem] },
      assignmentRows: { [mainItem.id]: mainItem, [assistantItem.id]: assistantItem },
    });
    const { PATCH } = await import("@/app/api/staff/users/[userId]/route");

    const response = await PATCH(new Request(`http://localhost/api/staff/users/${targetId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: "intern" }),
    }), { params: Promise.resolve({ userId: targetId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("DELETE FROM item_assignments WHERE id=?"),
      [`assignment-${mainItem.id}`],
    );
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("DELETE FROM item_assignments WHERE id=?"),
      [`assignment-${assistantItem.id}`],
    );
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("SET main_assignee_id=?,assistant_assignee_id=?,assigned_by=?"),
      [assistantItem.mainAssigneeId, null, actorId, `assignment-${assistantItem.id}`],
    );
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO item_assignment_logs"),
      expect.arrayContaining([mainItem.id, "SN-TECH-MAIN", targetId, null, "removed", actorId]),
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it.each([
    {
      action: "suspended",
      change: { active: false, suspensionReason: "No longer active" },
      nextRoleCode: undefined,
    },
    {
      action: "demoted",
      change: { role: "store" },
      nextRoleCode: "store",
    },
  ])("removes a Head Technician's item assignments when $action", async ({
    change,
    nextRoleCode,
  }) => {
    const activeItem: CleanupItem = {
      id: "item-head-active",
      serialNumber: "SN-HEAD-ACTIVE",
      mainAssigneeId: targetId,
      assistantAssigneeId: null,
    };
    const completedItem: CleanupItem = {
      id: "item-head-done",
      serialNumber: "SN-HEAD-DONE",
      mainAssigneeId: targetId,
      assistantAssigneeId: null,
    };
    mockAssignmentCleanup({
      accountRole: "head_technician",
      nextRoleCode,
      supervisedJobs: [],
      jobStatuses: { "job-active": "progress", "job-done": "done" },
      itemsByJob: {
        "job-active": [activeItem],
        "job-done": [completedItem],
      },
      assignmentRows: {
        [activeItem.id]: activeItem,
        [completedItem.id]: completedItem,
      },
    });
    const { PATCH } = await import("@/app/api/staff/users/[userId]/route");

    const response = await PATCH(new Request(`http://localhost/api/staff/users/${targetId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(change),
    }), { params: Promise.resolve({ userId: targetId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("FROM install_jobs WHERE supervisor_id=? AND deleted_at IS NULL"),
      [targetId],
    );
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE install_jobs SET supervisor_id"),
      expect.anything(),
    );
    expect(mocks.connection.execute.mock.calls.some(
      ([query, values]) => typeof query === "string" &&
        query.includes("FROM install_job_items i") &&
        query.includes("LEFT JOIN item_assignments ia") &&
        values?.[0] === "job-done",
    )).toBe(true);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO item_assignment_logs"),
      expect.arrayContaining(["SN-HEAD-ACTIVE", targetId, null, null, "removed", actorId]),
    );
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO item_assignment_logs"),
      expect.arrayContaining(["SN-HEAD-DONE", targetId, null, null, "removed", actorId]),
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it.each([
    {
      action: "suspended",
      change: { active: false, suspensionReason: "No longer active" },
      nextRoleCode: undefined,
    },
    {
      action: "demoted",
      change: { role: "store" },
      nextRoleCode: "store",
    },
  ])("reassigns active and completed SOs before a Head Technician is $action", async ({
    change,
    nextRoleCode,
  }) => {
    mockAssignmentCleanup({
      accountRole: "head_technician",
      nextRoleCode,
      supervisedJobs: [
        { id: "job-active", jobNumber: "SO70-001" },
        { id: "job-done", jobNumber: "SO70-002" },
      ],
      replacementSupervisors: [{ id: replacementSupervisorId }],
      jobStatuses: {},
      itemsByJob: {},
    });
    const { PATCH } = await import("@/app/api/staff/users/[userId]/route");

    const response = await PATCH(new Request(`http://localhost/api/staff/users/${targetId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(change),
    }), { params: Promise.resolve({ userId: targetId }) });

    expect(response.status).toBe(200);
    const supervisorUpdates = mocks.connection.execute.mock.calls.filter(
      ([query]) => typeof query === "string" && query.includes("UPDATE install_jobs SET supervisor_id=?"),
    );
    expect(supervisorUpdates).toHaveLength(2);
    expect(supervisorUpdates.map(([, values]) => values)).toEqual([
      [replacementSupervisorId, actorId, "job-active"],
      [replacementSupervisorId, actorId, "job-done"],
    ]);
    const supervisorHistory = mocks.writeAuditLog.mock.calls.filter(
      ([, , action]) => action === "job.supervisor_reassigned",
    );
    expect(supervisorHistory).toHaveLength(2);
    expect(supervisorHistory[0]).toEqual([
      mocks.connection,
      actorId,
      "job.supervisor_reassigned",
      "install_job",
      "job-active",
      {
        jobNumber: "SO70-001",
        oldSupervisorId: targetId,
        newSupervisorId: replacementSupervisorId,
      },
    ]);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
    expect(mocks.connection.execute.mock.calls.some(
      ([query]) => typeof query === "string" && /DELETE FROM (item_assignment_logs|audit_logs)/.test(query),
    )).toBe(false);
  });

  it("rolls back account changes and assignment cleanup if history logging fails", async () => {
    const item: CleanupItem = {
      id: "item-rollback",
      serialNumber: "SN-ROLLBACK",
      mainAssigneeId: targetId,
      assistantAssigneeId: null,
    };
    mockAssignmentCleanup({
      accountRole: "technician",
      jobStatuses: { "job-active": "progress" },
      itemsByJob: { "job-active": [item] },
      assignmentRows: { [item.id]: item },
      failOnHistoryInsert: true,
    });
    const { PATCH } = await import("@/app/api/staff/users/[userId]/route");

    const response = await PATCH(new Request(`http://localhost/api/staff/users/${targetId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active: false, suspensionReason: "No longer active" }),
    }), { params: Promise.resolve({ userId: targetId }) });

    expect(response.status).toBe(503);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE users SET"),
      expect.anything(),
    );
  });

  it("keeps item assignments when a Technician changes to another assignable Role", async () => {
    mockAssignmentCleanup({
      accountRole: "technician",
      nextRoleCode: "head_technician",
      jobStatuses: {},
      itemsByJob: {},
    });
    const { PATCH } = await import("@/app/api/staff/users/[userId]/route");

    const response = await PATCH(new Request(`http://localhost/api/staff/users/${targetId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: "head_technician" }),
    }), { params: Promise.resolve({ userId: targetId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("SELECT DISTINCT j.id"),
      expect.anything(),
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });
});
