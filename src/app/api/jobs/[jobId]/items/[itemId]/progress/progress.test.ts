import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ItemProgressScope } from "@/lib/item-progress";

const mocks = vi.hoisted(() => ({
  getDatabase: vi.fn(),
  execute: vi.fn(),
  getConnection: vi.fn(),
  sessionRole: null as string | null,
  sessionCookieToken: null as string | null,
  csrfCookieToken: "test-csrf-token",
  permissionGrants: {} as Record<string, number>,
  connection: {
    beginTransaction: vi.fn(),
    execute: vi.fn(),
    commit: vi.fn(),
    rollback: vi.fn(),
    release: vi.fn(),
  },
}));

vi.mock("@/lib/db", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => {
      const value = name === "csrf_token"
        ? mocks.csrfCookieToken
        : name === "roainstall_session"
          ? mocks.sessionCookieToken
          : null;
      return value ? { value } : undefined;
    },
  })),
}));

const actorId = "22222222-2222-4222-8222-222222222222";
const otherUserId = "33333333-3333-4333-8333-333333333333";
const jobId = "11111111-1111-4111-8111-111111111111";
const itemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const progressId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const itemScope: ItemProgressScope = {
  itemId,
  serialNumber: "SN-001",
  itemName: "Device A",
  mainAssigneeId: actorId,
  assistantAssigneeId: null,
};
const progressRow = {
  id: progressId,
  itemId,
  taskName: "Install OS",
  taskDescription: "Prepare image",
  status: "progress",
  assignedUserId: null,
  startedAt: "2026-01-01 10:00:00.000",
  completedAt: null,
  createdBy: actorId,
  updatedBy: actorId,
  createdAt: "2026-01-01 09:00:00.000",
  updatedAt: "2026-01-01 10:00:00.000",
  deletedAt: null,
  deletedBy: null,
  deletionSource: null,
  deletionBatchId: null,
  purgeNotifiedAt: null,
};

function request(
  method: string,
  body?: Record<string, unknown>,
  path = "progress",
  csrfHeader: string | null = mocks.csrfCookieToken,
) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (csrfHeader) headers["x-csrf-token"] = csrfHeader;
  return new Request(`http://localhost/api/jobs/${jobId}/items/${itemId}/${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function context(extra: Record<string, string> = {}) {
  return { params: Promise.resolve({ jobId, itemId, progressId, ...extra }) };
}

function setCurrentUser(role: string | null) {
  mocks.sessionRole = role;
  mocks.sessionCookieToken = role ? "test-session-token" : null;
}

function hasPermissionLookup(permission: string): boolean {
  return mocks.execute.mock.calls.some(([query, values]) =>
    typeof query === "string" &&
    query.includes("LEFT JOIN permissions p ON p.code = ?") &&
    Array.isArray(values) &&
    values[0] === permission);
}

describe("Item Progress API", () => {
  let assigneeIsValid = true;
  let currentAssignedUserId: string | null;
  let currentStatus: "waiting" | "progress" | "done";

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sessionRole = "technician";
    mocks.sessionCookieToken = "test-session-token";
    mocks.csrfCookieToken = "test-csrf-token";
    mocks.permissionGrants = {};
    assigneeIsValid = true;
    currentAssignedUserId = null;
    currentStatus = "progress";
    itemScope.mainAssigneeId = actorId;
    itemScope.assistantAssigneeId = null;
    mocks.getDatabase.mockReturnValue({ execute: mocks.execute, getConnection: mocks.getConnection });
    mocks.getConnection.mockResolvedValue(mocks.connection);
    mocks.execute.mockImplementation(async (query: string, values: unknown[] = []) => {
      if (query.includes("FROM auth_sessions s")) {
        return mocks.sessionRole
          ? [[{
            id: actorId,
            username: "test-user",
            email: "test@example.invalid",
            phone: null,
            displayName: "Test User",
            avatar: null,
            avatarStyle: "circle",
            role: mocks.sessionRole,
          }], []]
          : [[], []];
      }
      if (query.includes("LEFT JOIN permissions p ON p.code = ?")) {
        const role = mocks.sessionRole;
        const permission = String(values[0] ?? "");
        return role
          ? [[{ role, allowed: mocks.permissionGrants[`${role}:${permission}`] ?? 0 }], []]
          : [[], []];
      }
      if (query.includes("FROM install_jobs j")) return [[itemScope], []];
      if (query.includes("FROM item_progress_logs")) return [[{
        id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        progressId,
        itemId,
        action: "created",
      }], []];
      if (query.includes("FROM item_progress p")) return [[progressRow], []];
      return [[], []];
    });
    mocks.connection.execute.mockImplementation(async (query: string, values: unknown[] = []) => {
      if (query.includes("FROM install_jobs WHERE id=?")) {
        return [values[0] === jobId ? [{ id: jobId }] : [], []];
      }
      if (query.includes("FROM install_job_items")) {
        return values[0] === itemId && values[1] === jobId
          ? [[{ ...itemScope, fallbackAssigneeId: itemScope.mainAssigneeId }], []]
          : [[], []];
      }
      if (query.includes("FROM item_assignments")) return [[{
        mainAssigneeId: itemScope.mainAssigneeId,
        assistantAssigneeId: itemScope.assistantAssigneeId,
      }], []];
      if (query.includes("FROM users u JOIN roles r")) {
        return assigneeIsValid && values[0] === otherUserId ? [[{ id: otherUserId }], []] : [[], []];
      }
      if (query.includes("SELECT started_at AS startedAt")) {
        return [[{ startedAt: "2026-01-01 10:00:00.000", completedAt: "2026-01-01 11:00:00.000" }], []];
      }
      if (query.includes("SELECT deleted_at AS deletedAt")) {
        return [[{ deletedAt: "2026-01-02 12:00:00.000" }], []];
      }
      if (query.includes("FROM item_progress")) {
        if (values[0] !== progressId || values[1] !== itemId) return [[], []];
        if (query.includes("deleted_at IS NOT NULL")) {
          return [[{
            ...progressRow,
            deletedAt: "2026-01-02 12:00:00.000",
            deletedBy: actorId,
            deletionSource: "task",
          }], []];
        }
        return [[{ ...progressRow, assignedUserId: currentAssignedUserId, status: currentStatus }], []];
      }
      if (query.startsWith("UPDATE item_progress SET task_name")) {
        currentAssignedUserId = values[2] as string | null;
      }
      if (query.startsWith("UPDATE item_progress SET status")) {
        currentStatus = values[0] as "waiting" | "progress" | "done";
      }
      return [{ affectedRows: 1 }, []];
    });
  });

  it("allows Head Technician to perform Progress CRUD and Restore", async () => {
    const { POST } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/route");
    const { PATCH: update, DELETE } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/route");
    const { PATCH: changeStatus } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/status/route");
    const { PATCH: restore } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/restore/route");

    for (const role of ["head_technician"]) {
      currentAssignedUserId = null;
      currentStatus = "progress";
      setCurrentUser(role);
      const created = await POST(request("POST", {
        task_name: "Install OS",
        assigned_user_id: otherUserId,
      }), context());
      expect(created.status).toBe(201);
      const updated = await update(
        request("PATCH", { task_description: "Updated" }),
        context({ progressId }),
      );
      expect(updated.status).toBe(200);
      const status = await changeStatus(
        request("PATCH", { status: "done" }, `progress/${progressId}/status`),
        context({ progressId }),
      );
      expect(status.status).toBe(200);
      const deleted = await DELETE(
        request("DELETE", undefined, `progress/${progressId}`),
        context({ progressId }),
      );
      expect(deleted.status).toBe(200);

      const restored = await restore(
        request("PATCH", undefined, `progress/${progressId}/restore`),
        context({ progressId }),
      );
      expect(restored.status).toBe(200);
    }
    for (const permission of [
      "progress.create",
      "progress.update",
      "progress.change_status",
      "progress.delete",
      "progress.restore",
    ]) {
      expect(hasPermissionLookup(permission)).toBe(true);
    }
  });

  it("lets a Technician read Progress for an item they are not assigned to", async () => {
    itemScope.mainAssigneeId = otherUserId;
    const { GET } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/route");

    const response = await GET(request("GET"), context());

    expect(response.status).toBe(200);
    expect(mocks.execute.mock.calls.some(([query]) =>
      typeof query === "string" && query.includes("p.deleted_at IS NULL"))).toBe(true);
  });

  it("allows Intern read-only access to Progress", async () => {
    setCurrentUser("intern");
    const { GET } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/route");

    const response = await GET(request("GET"), context());

    expect(response.status).toBe(200);
    expect(hasPermissionLookup("progress.view")).toBe(true);
  });

  it("allows a Technician to write Progress only when assigned to the S/N", async () => {
    const { POST } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/route");

    const response = await POST(request("POST", {
      task_name: "Install OS",
      task_description: "Prepare image",
    }), context());

    expect(response.status).toBe(201);
    expect(hasPermissionLookup("progress.create")).toBe(true);
    const logCalls = mocks.connection.execute.mock.calls.filter(
      ([query]) => typeof query === "string" && query.includes("INSERT INTO item_progress_logs"),
    );
    expect(logCalls).toHaveLength(1);
    expect((logCalls[0][1] as unknown[])[1]).toBeDefined();
  });

  it("allows a Technician assigned as the assistant to write Progress", async () => {
    itemScope.mainAssigneeId = otherUserId;
    itemScope.assistantAssigneeId = actorId;
    const { POST } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/route");

    const response = await POST(request("POST", { task_name: "Install OS" }), context());

    expect(response.status).toBe(201);
  });

  it("denies a Technician writing to an unassigned S/N", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("FROM install_jobs WHERE id=?")) return [[{ id: jobId }], []];
      if (query.includes("FROM install_job_items")) return [[{ ...itemScope, fallbackAssigneeId: otherUserId }], []];
      if (query.includes("FROM item_assignments")) return [[{
        mainAssigneeId: otherUserId,
        assistantAssigneeId: null,
      }], []];
      return [{ affectedRows: 1 }, []];
    });
    const { POST } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/route");

    const response = await POST(request("POST", { task_name: "Install OS" }), context());

    expect(response.status).toBe(403);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO item_progress"),
      expect.anything(),
    );
  });

  it.each(["admin", "store", "user", "intern"])(
    "hard-denies %s from every Progress mutation despite permission grants",
    async (role) => {
      setCurrentUser(role);
      for (const permission of [
        "progress.create",
        "progress.update",
        "progress.delete",
        "progress.restore",
        "progress.change_status",
      ]) {
        mocks.permissionGrants[`${role}:${permission}`] = 1;
      }

      const { POST } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/route");
      const { PATCH: update, DELETE } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/route");
      const { PATCH: changeStatus } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/status/route");
      const { PATCH: restore } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/restore/route");

      const responses = await Promise.all([
        POST(request("POST", { task_name: "Install OS" }), context()),
        update(request("PATCH", { task_name: "Updated" }), context()),
        DELETE(request("DELETE"), context()),
        changeStatus(request("PATCH", { status: "done" }), context()),
        restore(request("PATCH"), context()),
      ]);

      expect(responses.map((response) => response.status)).toEqual([403, 403, 403, 403, 403]);
      expect(mocks.getConnection).not.toHaveBeenCalled();
    },
  );

  it("keeps Store and User from Progress create/restore despite grants", async () => {
    const { POST } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/route");
    const { PATCH: restore } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/restore/route");

    for (const role of ["store", "user"]) {
      setCurrentUser(role);
      mocks.permissionGrants[`${role}:progress.create`] = 1;
      mocks.permissionGrants[`${role}:progress.restore`] = 1;
      const createResponse = await POST(request("POST", { task_name: "Inventory check" }), context());
      const restoreResponse = await restore(
        request("PATCH", undefined, `progress/${progressId}/restore`),
        context({ progressId }),
      );
      expect(createResponse.status).toBe(403);
      expect(restoreResponse.status).toBe(403);
    }
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("hard-denies Store and User from Progress create despite permission grants", async () => {
    const { POST } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/route");

    setCurrentUser("store");
    const storeDenied = await POST(request("POST", { task_name: "Inventory check" }), context());
    expect(storeDenied.status).toBe(403);

    mocks.permissionGrants["store:progress.create"] = 1;
    const storeAllowed = await POST(request("POST", { task_name: "Inventory check" }), context());
    expect(storeAllowed.status).toBe(403);

    setCurrentUser("user");
    const legacyDenied = await POST(request("POST", { task_name: "Install OS" }), context());
    expect(legacyDenied.status).toBe(403);

    mocks.permissionGrants["user:progress.create"] = 1;
    const legacyResponse = await POST(request("POST", { task_name: "Install OS" }), context());
    expect(legacyResponse.status).toBe(403);
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("rejects missing sessions on every endpoint", async () => {
    const { GET: list } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/route");
    const { POST } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/route");
    const { PATCH: update, DELETE } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/route");
    const { PATCH: changeStatus } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/status/route");
    const { PATCH: restore } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/restore/route");
    const { GET: history } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/history/route");
    setCurrentUser(null);

    const responses = await Promise.all([
      list(request("GET"), context()),
      POST(request("POST", { task_name: "Install OS" }), context()),
      update(request("PATCH", { task_name: "Updated" }), context({ progressId })),
      DELETE(request("DELETE", undefined, `progress/${progressId}`), context({ progressId })),
      changeStatus(request("PATCH", { status: "done" }, `progress/${progressId}/status`), context({ progressId })),
      restore(request("PATCH", undefined, `progress/${progressId}/restore`), context({ progressId })),
      history(request("GET", undefined, "progress/history"), context()),
    ]);

    expect(responses.map((response) => response.status)).toEqual([401, 401, 401, 401, 401, 401, 401]);
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("uses real CSRF validation to reject every mutation endpoint", async () => {
    const { POST } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/route");
    const { PATCH: update, DELETE } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/route");
    const { PATCH: changeStatus } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/status/route");
    const { PATCH: restore } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/restore/route");
    setCurrentUser("technician");

    const responses = await Promise.all([
      POST(request("POST", { task_name: "Install OS" }, "progress", "wrong-token"), context()),
      update(request("PATCH", { task_name: "Updated" }, `progress/${progressId}`, "wrong-token"), context({ progressId })),
      DELETE(request("DELETE", undefined, `progress/${progressId}`, "wrong-token"), context({ progressId })),
      changeStatus(
        request("PATCH", { status: "done" }, `progress/${progressId}/status`, "wrong-token"),
        context({ progressId }),
      ),
      restore(request("PATCH", undefined, `progress/${progressId}/restore`, "wrong-token"), context({ progressId })),
    ]);

    expect(responses.map((response) => response.status)).toEqual([403, 403, 403, 403, 403]);
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("rejects mismatched job/item/progress IDs and soft-deleted parents or Progress", async () => {
    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/route");
    const wrongJob = "99999999-9999-4999-8999-999999999999";
    const mismatch = await PATCH(
      request("PATCH", { task_name: "Changed" }),
      { params: Promise.resolve({ jobId: wrongJob, itemId, progressId }) },
    );
    expect(mismatch.status).toBe(404);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("deleted_at IS NULL FOR UPDATE"),
      [wrongJob],
    );

    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("FROM install_jobs WHERE id=?")) return [[], []];
      return [{ affectedRows: 1 }, []];
    });
    const deletedJob = await PATCH(
      request("PATCH", { task_name: "Changed" }),
      context({ progressId }),
    );
    expect(deletedJob.status).toBe(404);

    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("FROM install_jobs WHERE id=?")) return [[{ id: jobId }], []];
      if (query.includes("FROM install_job_items")) return [[], []];
      return [{ affectedRows: 1 }, []];
    });
    const deletedItem = await PATCH(
      request("PATCH", { task_name: "Changed" }),
      context({ progressId }),
    );
    expect(deletedItem.status).toBe(404);

    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("FROM install_jobs WHERE id=?")) return [[{ id: jobId }], []];
      if (query.includes("FROM install_job_items")) {
        return [[{ ...itemScope, fallbackAssigneeId: actorId }], []];
      }
      if (query.includes("FROM item_assignments")) return [[{
        mainAssigneeId: actorId,
        assistantAssigneeId: null,
      }], []];
      if (query.includes("FROM item_progress")) return [[], []];
      return [{ affectedRows: 1 }, []];
    });
    const wrongProgress = await PATCH(
      request("PATCH", { task_name: "Changed" }),
      context({ progressId: otherUserId }),
    );
    expect(wrongProgress.status).toBe(404);
    const deletedProgress = await PATCH(
      request("PATCH", { task_name: "Changed" }),
      context({ progressId }),
    );
    expect(deletedProgress.status).toBe(404);
    expect(mocks.connection.execute.mock.calls.some(([query]) =>
      typeof query === "string" && query.includes("FROM item_progress") &&
        query.includes("deleted_at IS NULL"))).toBe(true);
  });

  it("blocks Technician detail and status writes for an unassigned S/N", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("FROM install_jobs WHERE id=?")) return [[{ id: jobId }], []];
      if (query.includes("FROM install_job_items")) return [[{
        ...itemScope,
        fallbackAssigneeId: otherUserId,
        mainAssigneeId: otherUserId,
      }], []];
      if (query.includes("FROM item_assignments")) return [[{
        mainAssigneeId: otherUserId,
        assistantAssigneeId: null,
      }], []];
      return [{ affectedRows: 1 }, []];
    });
    const { PATCH: update } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/route");
    const { PATCH: changeStatus } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/status/route");

    const updateResponse = await update(
      request("PATCH", { task_name: "Changed" }),
      context({ progressId }),
    );
    const statusResponse = await changeStatus(
      request("PATCH", { status: "done" }, `progress/${progressId}/status`),
      context({ progressId }),
    );

    expect(updateResponse.status).toBe(403);
    expect(statusResponse.status).toBe(403);
    expect(mocks.connection.rollback).toHaveBeenCalledTimes(2);
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("rejects invalid or inactive Progress assignees", async () => {
    assigneeIsValid = false;
    const { POST } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/route");

    const response = await POST(request("POST", {
      task_name: "Install OS",
      assigned_user_id: otherUserId,
    }), context());

    expect(response.status).toBe(400);
    const assigneeQuery = mocks.connection.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("FROM users u JOIN roles r"),
    );
    expect(assigneeQuery?.[0]).toContain("u.suspended_at IS NULL AND u.deleted_at IS NULL");
    expect(assigneeQuery?.[1]).toEqual([otherUserId, "head_technician", "technician"]);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
  });

  it("rolls back Progress creation when its history log fails", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("FROM install_jobs WHERE id=?")) return [[{ id: jobId }], []];
      if (query.includes("FROM install_job_items")) return [[{ ...itemScope, fallbackAssigneeId: actorId }], []];
      if (query.includes("FROM item_assignments")) return [[{
        mainAssigneeId: actorId,
        assistantAssigneeId: null,
      }], []];
      if (query.includes("INSERT INTO item_progress_logs")) throw new Error("log insert failed");
      return [{ affectedRows: 1 }, []];
    });
    const { POST } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/route");

    const response = await POST(request("POST", { task_name: "Install OS" }), context());

    expect(response.status).toBe(503);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("updates task details and logs assignment and unassignment changes", async () => {
    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/route");

    const assigned = await PATCH(
      request("PATCH", { task_name: "Install Windows", assigned_user_id: otherUserId }),
      context({ progressId }),
    );
    expect(assigned.status).toBe(200);

    currentAssignedUserId = otherUserId;
    const unassigned = await PATCH(
      request("PATCH", { assigned_user_id: null }),
      context({ progressId }),
    );
    expect(unassigned.status).toBe(200);
    const actions = mocks.connection.execute.mock.calls
      .filter(([query]) => typeof query === "string" && query.includes("INSERT INTO item_progress_logs"))
      .map(([, values]) => (values as unknown[])[5]);
    expect(actions).toContain("updated");
    expect(actions).toContain("assigned");
    expect(actions).toContain("unassigned");
  });

  it("changes status using server timestamps and clears completion time when reopened", async () => {
    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/status/route");

    const completed = await PATCH(
      request("PATCH", { status: "done" }, `progress/${progressId}/status`),
      context({ progressId }),
    );
    expect(completed.status).toBe(200);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("completed_at=UTC_TIMESTAMP(3)"),
      ["done", actorId, progressId, itemId],
    );

    const reopened = await PATCH(
      request("PATCH", { status: "progress" }, `progress/${progressId}/status`),
      context({ progressId }),
    );
    expect(reopened.status).toBe(200);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("completed_at=NULL"),
      ["progress", actorId, progressId, itemId],
    );
  });

  it("starts work using a server timestamp when moving from waiting to progress", async () => {
    currentStatus = "waiting";
    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/status/route");

    const response = await PATCH(
      request("PATCH", { status: "progress" }, `progress/${progressId}/status`),
      context({ progressId }),
    );

    expect(response.status).toBe(200);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("started_at=UTC_TIMESTAMP(3)"),
      ["progress", actorId, progressId, itemId],
    );
  });

  it("lets Head Technician soft-delete and restore Progress without physical deletion", async () => {
    const { DELETE } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/route");
    const { PATCH: restore } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/restore/route");

    setCurrentUser("head_technician");
    const deleted = await DELETE(
      request("DELETE", undefined, `progress/${progressId}`),
      context({ progressId }),
    );
    expect(deleted.status).toBe(200);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("SET deleted_at=UTC_TIMESTAMP(3)"),
      [actorId, actorId, progressId, itemId],
    );
    const trashLog = mocks.connection.execute.mock.calls.find(
      ([query, values]) => typeof query === "string" && query.includes("INSERT INTO item_progress_logs") &&
        (values as unknown[])[5] === "trashed",
    );
    expect(trashLog).toBeDefined();
    expect(JSON.parse(String((trashLog?.[1] as unknown[])[7])).deleted_at).toBe("2026-01-02 12:00:00.000");
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringMatching(/^\s*DELETE\s+FROM\s+item_progress/i),
      expect.anything(),
    );

    const restored = await restore(
      request("PATCH", undefined, `progress/${progressId}/restore`),
      context({ progressId }),
    );
    expect(restored.status).toBe(200);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("SET deleted_at=NULL"),
      [actorId, progressId, itemId],
    );
  });

  it("allows Technician delete/restore and denies Store/User regardless of grants", async () => {
    const { DELETE } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/route");
    const { PATCH: restore } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/[progressId]/restore/route");

    const allowedDelete = await DELETE(
      request("DELETE", undefined, `progress/${progressId}`),
      context({ progressId }),
    );
    const allowedRestore = await restore(
      request("PATCH", undefined, `progress/${progressId}/restore`),
      context({ progressId }),
    );
    expect(allowedDelete.status).toBe(200);
    expect(allowedRestore.status).toBe(200);

    setCurrentUser("store");
    mocks.permissionGrants["store:progress.restore"] = 1;
    const storeRestore = await restore(
      request("PATCH", undefined, `progress/${progressId}/restore`),
      context({ progressId }),
    );
    expect(storeRestore.status).toBe(403);

    setCurrentUser("user");
    mocks.permissionGrants["user:progress.restore"] = 1;
    const legacyRestore = await restore(
      request("PATCH", undefined, `progress/${progressId}/restore`),
      context({ progressId }),
    );
    expect(legacyRestore.status).toBe(403);
  });

  it("returns Progress history for an active S/N, including soft-deleted records", async () => {
    const { GET } = await import("@/app/api/jobs/[jobId]/items/[itemId]/progress/history/route");

    const response = await GET(request("GET", undefined, "progress/history"), context());

    expect(response.status).toBe(200);
    expect(hasPermissionLookup("progress.view")).toBe(true);
    expect(mocks.execute).toHaveBeenCalledWith(
      expect.stringContaining("WHERE item_id=?"),
      [itemId],
    );
  });
});
