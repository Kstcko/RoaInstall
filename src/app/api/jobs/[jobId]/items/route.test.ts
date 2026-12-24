import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveItemAssignment } from "@/lib/item-assignments";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getDatabase: vi.fn(),
  getConnection: vi.fn(),
  execute: vi.fn(),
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
  syncJobStatusFromItems: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/permissions", () => ({
  ASSIGNABLE_ASSISTANT_ROLE_CODES: ["head_technician", "technician", "intern"],
  ASSIGNABLE_ROLE_CODES: ["head_technician", "technician"],
  canAssignSupervisor: (role: string) => ["head_technician", "technician"].includes(role),
  requirePermission: mocks.requirePermission,
}));
vi.mock("@/lib/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/csrf", () => ({ validateCsrfToken: mocks.validateCsrfToken }));
vi.mock("@/lib/job-status", () => ({ syncJobStatusFromItems: mocks.syncJobStatusFromItems }));
vi.mock("@/lib/item-assignments", async () => {
  const actual = await vi.importActual<typeof import("@/lib/item-assignments")>("@/lib/item-assignments");
  return {
    ...actual,
    saveItemAssignment: vi.fn(),
    validateItemAssignees: vi.fn().mockResolvedValue(true),
  };
});

const actorId = "22222222-2222-4222-8222-222222222222";
const jobId = "11111111-1111-4111-8111-111111111111";
const targetTechnicianId = "33333333-3333-4333-8333-333333333333";
const internId = "55555555-5555-4555-8555-555555555555";

function createRequest(items: Record<string, unknown>[]) {
  return new Request(`http://localhost/api/jobs/${jobId}/items`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items }),
  });
}

describe("PUT /api/jobs/[jobId]/items duplicate IDs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "admin" });
    mocks.getDatabase.mockReturnValue({ getConnection: mocks.getConnection, execute: mocks.execute });
    mocks.getConnection.mockResolvedValue(mocks.connection);
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.validateCsrfToken.mockResolvedValue(true);
  });

  it("rejects item IDs that differ only by letter case before opening a transaction", async () => {
    const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");
    const response = await PUT(createRequest([
      { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", itemName: "Device A" },
      { id: "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA", itemName: "Device B" },
    ]), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(typeof body.error).toBe("string");
    expect(mocks.getConnection).not.toHaveBeenCalled();
    expect(mocks.connection.beginTransaction).not.toHaveBeenCalled();
  });

  it("allows multiple null IDs and lets the server generate distinct IDs", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id,status FROM install_jobs")) return [[{ id: jobId, status: "progress" }], []];
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) return [[], []];
      return [[], []];
    });
    const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");

    const response = await PUT(createRequest([
      { id: null, itemName: "Device A", serialNumber: "SN-001" },
      { id: null, itemName: "Device B", serialNumber: "SN-002" },
    ]), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.beginTransaction).toHaveBeenCalledTimes(1);
    expect(mocks.connection.commit).toHaveBeenCalledTimes(1);
    const insertedIds = mocks.connection.execute.mock.calls
      .filter(([query]) => typeof query === "string" && query.includes("INSERT INTO install_job_items"))
      .map(([, values]) => (values as unknown[])[0]);
    expect(insertedIds).toHaveLength(2);
    expect(new Set(insertedIds).size).toBe(2);
  });

  it("allows multiple items with the same Serial Number", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id,status FROM install_jobs")) return [[{ id: jobId, status: "progress" }], []];
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) return [[], []];
      return [[], []];
    });
    const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");

    const response = await PUT(createRequest([
      { id: null, itemName: "Device A", serialNumber: "SN-001" },
      { id: null, itemName: "Device B", serialNumber: "SN-001" },
    ]), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    const inserts = mocks.connection.execute.mock.calls.filter(([query]) =>
      typeof query === "string" && query.includes("INSERT INTO install_job_items"),
    );
    expect(inserts).toHaveLength(2);
    expect(inserts.map(([, values]) => (values as unknown[])[3])).toEqual(["SN-001", "SN-001"]);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("matches existing item and assignee IDs when casing differs", async () => {
    const itemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

    mocks.connection.execute.mockImplementation(async (query: string, values?: unknown[]) => {
      if (query.includes("SELECT id,status FROM install_jobs")) {
        return [[{ id: jobId, status: "progress" }], []];
      }
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
        return [[{
          id: itemId.toUpperCase(),
          serialNumber: "SN-001",
          assignedUserId: actorId.toUpperCase(),
          assistantUserId: null,
        }], []];
      }
      if (query.includes("FROM users WHERE id=? FOR UPDATE")) {
        return [[{
          id: String(values?.[0] ?? actorId),
          displayName: "Technician",
          isActive: 1,
          suspendedAt: null,
          deletedAt: null,
          roleId: "technician-role",
        }], []];
      }
      if (query.includes("FROM roles WHERE id=? FOR UPDATE")) {
        return [[{ id: "technician-role", code: "technician", isActive: 1 }], []];
      }
      return [[], []];
    });

    const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");

    const response = await PUT(createRequest([
      {
        id: itemId.toUpperCase(),
        itemName: "Device A",
        serialNumber: "SN-001",
        assignedUserId: actorId.toUpperCase(),
      },
    ]), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.update");
    expect(mocks.requirePermission).not.toHaveBeenCalledWith(actorId, "jobs.assign_supervisor");

    const updateCall = mocks.connection.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("UPDATE install_job_items SET item_name"),
    );

    expect(updateCall).toBeDefined();
    expect((updateCall?.[1] as unknown[])[4]).toBe(itemId);
    expect(mocks.connection.commit).toHaveBeenCalledTimes(1);
  });

  it("lists deleted items only in the explicit Trash view", async () => {
    mocks.execute.mockResolvedValue([[{ id: "deleted-item" }], []]);
    const { GET } = await import("@/app/api/jobs/[jobId]/items/route");

    const response = await GET(
      new Request(`http://localhost/api/jobs/${jobId}/items?trash=1`),
      { params: Promise.resolve({ jobId }) },
    );

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.view");
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "trash.view");
    expect(mocks.execute).toHaveBeenCalledWith(
      expect.stringContaining("i.deleted_at IS NOT NULL"),
      [jobId],
    );
  });

  it("lists all active items for a technician without applying assignment write scope", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "technician" });
    mocks.execute.mockResolvedValue([[{ id: "assigned-item" }], []]);
    const { GET } = await import("@/app/api/jobs/[jobId]/items/route");

    const response = await GET(
      new Request(`http://localhost/api/jobs/${jobId}/items`),
      { params: Promise.resolve({ jobId }) },
    );

    expect(response.status).toBe(200);
    expect(mocks.execute).toHaveBeenCalledWith(
      expect.stringContaining("WHERE i.job_id=? AND i.deleted_at IS NULL AND j.deleted_at IS NULL"),
      [jobId],
    );
    expect(mocks.execute.mock.calls[0][0]).not.toContain("ia.assistant_assignee_id=?");
  });

  it.each(["technician", "intern", "user"])(
    "blocks %s from deleting an S/N with an assignment",
    async (role) => {
      const itemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      mocks.getCurrentUser.mockResolvedValue({ id: actorId, role });
      mocks.connection.execute.mockImplementation(async (query: string) => {
        if (query.includes("SELECT id,status FROM install_jobs")) return [[{ id: jobId, status: "progress" }], []];
        if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
          return [[{
            id: itemId,
            serialNumber: "SN-001",
            assignedUserId: "33333333-3333-4333-8333-333333333333",
            assistantUserId: null,
          }], []];
        }
        return [{ affectedRows: 1 }, []];
      });
      const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");

      const response = await PUT(createRequest([]), { params: Promise.resolve({ jobId }) });

      expect(response.status).toBe(403);
      expect(mocks.connection.commit).not.toHaveBeenCalled();
      expect(vi.mocked(saveItemAssignment)).not.toHaveBeenCalled();
    },
  );

  it("blocks Head Technician from soft-deleting an assigned S/N", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    const itemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id,status FROM install_jobs")) return [[{ id: jobId, status: "progress" }], []];
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
        return [[{
          id: itemId,
          serialNumber: "SN-001",
          assignedUserId: actorId,
          assistantUserId: "33333333-3333-4333-8333-333333333333",
        }], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");

    const response = await PUT(createRequest([]), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(403);
    expect(vi.mocked(saveItemAssignment)).not.toHaveBeenCalled();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("allows Head Technician to cancel Main and Assistant assignments with removed history", async () => {
    const itemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id,status FROM install_jobs")) return [[{ id: jobId, status: "progress" }], []];
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
        return [[{
          id: itemId,
          itemName: "Device A",
          serialNumber: "SN-001",
          department: null,
          assignedUserId: "33333333-3333-4333-8333-333333333333",
          assistantUserId: "44444444-4444-4444-8444-444444444444",
        }], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");

    const response = await PUT(createRequest([{
      id: itemId,
      itemName: "Device A",
      serialNumber: "SN-001",
      department: null,
      assignedUserId: null,
      assistantUserId: null,
    }]), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    expect(vi.mocked(saveItemAssignment)).toHaveBeenCalledWith(
      expect.anything(),
      itemId,
      "SN-001",
      { mainAssigneeId: null, assistantAssigneeId: null },
      actorId,
    );
  });

  it.each(["admin", "store"])(
    "allows %s to delete an S/N with no assignment",
    async (role) => {
      const itemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      mocks.getCurrentUser.mockResolvedValue({ id: actorId, role });
      mocks.connection.execute.mockImplementation(async (query: string) => {
        if (query.includes("SELECT id,status FROM install_jobs")) return [[{ id: jobId, status: "progress" }], []];
        if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
          return [[{
            id: itemId,
            itemName: "Device A",
            serialNumber: "SN-001",
            department: null,
            assignedUserId: null,
            assistantUserId: null,
          }], []];
        }
        return [{ affectedRows: 1 }, []];
      });
      const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");

      const response = await PUT(createRequest([]), { params: Promise.resolve({ jobId }) });

      expect(response.status).toBe(200);
      expect(vi.mocked(saveItemAssignment)).not.toHaveBeenCalled();
    },
  );

  it.each(["admin", "store"])(
    "tells %s to cancel assignments through Head Technician before deleting",
    async (role) => {
      const itemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      mocks.getCurrentUser.mockResolvedValue({ id: actorId, role });
      mocks.connection.execute.mockImplementation(async (query: string) => {
        if (query.includes("SELECT id,status FROM install_jobs")) return [[{ id: jobId, status: "progress" }], []];
        if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
          return [[{
            id: itemId,
            serialNumber: "SN-001",
            assignedUserId: "33333333-3333-4333-8333-333333333333",
            assistantUserId: "44444444-4444-4444-8444-444444444444",
          }], []];
        }
        return [{ affectedRows: 1 }, []];
      });
      const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");

      const response = await PUT(createRequest([]), { params: Promise.resolve({ jobId }) });
      const body = await response.json();

      expect(response.status).toBe(409);
      expect(body.error).toContain("Head Technician");
      expect(vi.mocked(saveItemAssignment)).not.toHaveBeenCalled();
    },
  );

  it("allows deleting one of multiple active S/N on a Done SO and uses row locks", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "admin" });
    const retainedItemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const deletedItemId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id,status FROM install_jobs")) {
        return [[{ id: jobId, status: "done" }], []];
      }
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
        return [[
          { id: retainedItemId, itemName: "Device A", serialNumber: "SN-001", department: null, status: "done", assignedUserId: null, assistantUserId: null },
          { id: deletedItemId, itemName: "Device B", serialNumber: "SN-002", department: null, status: "done", assignedUserId: null, assistantUserId: null },
        ], []];
      }
      if (query.includes("SELECT id,status FROM install_job_items")) {
        return [[{ id: retainedItemId, status: "done" }], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");

    const response = await PUT(createRequest([
      { id: retainedItemId, itemName: "Device A", serialNumber: "SN-001", assignedUserId: null },
    ]), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("SELECT id,status FROM install_jobs"),
      [jobId],
    );
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("WHERE i.job_id=? AND i.deleted_at IS NULL"),
      [jobId],
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("rejects deleting the last active S/N of a Done SO and rolls back", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    const itemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id,status FROM install_jobs")) {
        return [[{ id: jobId, status: "done" }], []];
      }
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
        return [[{ id: itemId, serialNumber: "SN-001", status: "done", assignedUserId: actorId, assistantUserId: null }], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");

    const response = await PUT(createRequest([]), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(409);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("SET deleted_at=UTC_TIMESTAMP"),
      expect.anything(),
    );
  });

  it("rejects adding a new S/N to a Done SO instead of assigning it an unverified status", async () => {
    const retainedItemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id,status FROM install_jobs")) {
        return [[{ id: jobId, status: "done" }], []];
      }
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
        return [[{
          id: retainedItemId,
          itemName: "Device A",
          serialNumber: "SN-001",
          status: "done",
          assignedUserId: null,
          assistantUserId: null,
        }], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");

    const response = await PUT(createRequest([
      { itemName: "Device B", serialNumber: "SN-002", status: "done" },
    ]), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(409);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO install_job_items"),
      expect.anything(),
    );
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("rejects retaining any non-done S/N in the requested active list of a Done SO", async () => {
    const doneItemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const progressItemId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id,status FROM install_jobs")) {
        return [[{ id: jobId, status: "done" }], []];
      }
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
        return [[
          { id: doneItemId, itemName: "Device A", serialNumber: "SN-001", status: "done" },
          { id: progressItemId, itemName: "Device B", serialNumber: "SN-002", status: "progress" },
        ], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");

    const response = await PUT(createRequest([
      { id: doneItemId, itemName: "Device A", serialNumber: "SN-001" },
      { id: progressItemId, itemName: "Device B", serialNumber: "SN-002" },
    ]), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(409);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE install_job_items"),
      expect.anything(),
    );
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("rolls back if the final active S/N state is not Done", async () => {
    const itemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    let activeReadCount = 0;
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id,status FROM install_jobs")) {
        return [[{ id: jobId, status: "done" }], []];
      }
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
        return [[{
          id: itemId,
          itemName: "Device A",
          serialNumber: "SN-001",
          department: null,
          status: "done",
          assignedUserId: null,
          assistantUserId: null,
        }], []];
      }
      if (query.includes("SELECT id,status FROM install_job_items")) {
        activeReadCount += 1;
        return [[{ id: itemId, status: "progress" }], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");

    const response = await PUT(createRequest([
      { id: itemId, itemName: "Device A", serialNumber: "SN-001" },
    ]), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(409);
    expect(activeReadCount).toBe(1);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("rolls back S/N deletion when writing the audit log fails", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "admin" });
    const itemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id,status FROM install_jobs")) {
        return [[{ id: jobId, status: "progress" }], []];
      }
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
        return [[{ id: itemId, serialNumber: "SN-001", assignedUserId: null, assistantUserId: null }], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    mocks.writeAuditLog.mockRejectedValueOnce(new Error("audit write failed"));
    const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");

    const response = await PUT(createRequest([]), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(503);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("denies Technician from editing S/N details even if permission mocks allow", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "technician" });
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id,status FROM install_jobs")) {
        return [[{ id: jobId, status: "progress" }], []];
      }
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
        return [[{
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          itemName: "Device A",
          serialNumber: "SN-001",
          department: null,
          assignedUserId: null,
          assistantUserId: null,
        }], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");

    const response = await PUT(createRequest([
      { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", itemName: "Changed", serialNumber: "SN-001" },
    ]), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(403);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.assign_supervisor");
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("denies Technician assignment requests without jobs.assign_supervisor before opening a transaction", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "technician" });
    mocks.requirePermission.mockRejectedValue(new Error("FORBIDDEN"));
    const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");

    const response = await PUT(createRequest([]), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(403);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.assign_supervisor");
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it.each(["admin", "technician"])(
    "applies Main Technician and Assistant assignment permission for %s without editing S/N details",
    async (role) => {
      const itemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      mocks.getCurrentUser.mockResolvedValue({ id: actorId, role });
      mocks.connection.execute.mockImplementation(async (query: string, values?: unknown[]) => {
        if (query.includes("SELECT id,status FROM install_jobs")) {
          return [[{ id: jobId, status: "progress" }], []];
        }
        if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
          return [[{
            id: itemId,
            itemName: "Device A",
            serialNumber: "SN-001",
            department: "Ops",
            assignedUserId: "77777777-7777-4777-8777-777777777777",
            assistantUserId: null,
          }], []];
        }
        if (query.includes("FROM users WHERE id=? FOR UPDATE")) {
          const id = String(values?.[0] ?? "");
          const isIntern = id === internId;
          return [[{
            id,
            displayName: isIntern ? "Intern" : "Technician",
            isActive: 1,
            suspendedAt: null,
            deletedAt: null,
            roleId: isIntern ? "intern-role" : "technician-role",
          }], []];
        }
        if (query.includes("FROM roles WHERE id=? FOR UPDATE")) {
          const roleId = String(values?.[0] ?? "");
          return [[{
            id: roleId,
            code: roleId === "intern-role" ? "intern" : "technician",
            isActive: 1,
          }], []];
        }
        return [{ affectedRows: 1 }, []];
      });
      const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");

      const response = await PUT(createRequest([
        {
          id: itemId,
          itemName: "Device A",
          serialNumber: "SN-001",
          department: "Ops",
          assignedUserId: targetTechnicianId,
          assistantUserId: internId,
        },
      ]), { params: Promise.resolve({ jobId }) });

      if (role === "admin") {
        expect(response.status).toBe(403);
        expect(mocks.requirePermission).not.toHaveBeenCalledWith(actorId, "jobs.assign_supervisor");
        expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.update");
        expect(mocks.connection.rollback).toHaveBeenCalledOnce();
        expect(mocks.connection.commit).not.toHaveBeenCalled();
      } else {
        expect(response.status).toBe(200);
        expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.assign_supervisor");
        expect(mocks.requirePermission).not.toHaveBeenCalledWith(actorId, "jobs.update");
        expect(mocks.connection.commit).toHaveBeenCalledOnce();
      }
    },
  );

  it("denies Admin from assigning a newly added S/N", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "admin" });
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id,status FROM install_jobs")) {
        return [[{ id: jobId, status: "progress" }], []];
      }
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
        return [[], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");

    const response = await PUT(createRequest([
      {
        itemName: "Device B",
        serialNumber: "SN-002",
        assignedUserId: targetTechnicianId,
        assistantUserId: internId,
      },
    ]), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(403);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
    expect(vi.mocked(saveItemAssignment)).not.toHaveBeenCalled();
  });

  it("allows Head Technician assignment-only updates but rejects machine-detail changes", async () => {
    const itemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id,status FROM install_jobs")) return [[{ id: jobId, status: "progress" }], []];
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
        return [[{
          id: itemId,
          itemName: "Device A",
          serialNumber: "SN-001",
          department: "Ops",
          assignedUserId: "33333333-3333-4333-8333-333333333333",
          assistantUserId: null,
        }], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");

    const changed = await PUT(createRequest([
      { id: itemId, itemName: "Device B", serialNumber: "SN-001", department: "Ops" },
    ]), { params: Promise.resolve({ jobId }) });
    expect(changed.status).toBe(403);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();

    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    mocks.getDatabase.mockReturnValue({ getConnection: mocks.getConnection, execute: mocks.execute });
    mocks.getConnection.mockResolvedValue(mocks.connection);
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.validateCsrfToken.mockResolvedValue(true);
    mocks.connection.execute.mockImplementation(async (query: string, values?: unknown[]) => {
      if (query.includes("SELECT id,status FROM install_jobs")) return [[{ id: jobId, status: "progress" }], []];
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
        return [[{
          id: itemId,
          itemName: "Device A",
          serialNumber: "SN-001",
          department: "Ops",
          assignedUserId: "33333333-3333-4333-8333-333333333333",
          assistantUserId: null,
        }], []];
      }
      if (query.includes("FROM users WHERE id=? FOR UPDATE")) {
        return [[{
          id: String(values?.[0] ?? actorId),
          displayName: "Technician",
          isActive: 1,
          suspendedAt: null,
          deletedAt: null,
          roleId: "technician-role",
        }], []];
      }
      if (query.includes("FROM roles WHERE id=? FOR UPDATE")) {
        return [[{ id: "technician-role", code: "technician", isActive: 1 }], []];
      }
      return [{ affectedRows: 1 }, []];
    });

    const assigned = await PUT(createRequest([
      {
        id: itemId,
        itemName: "Device A",
        serialNumber: "SN-001",
        department: "Ops",
        assignedUserId: actorId,
      },
    ]), { params: Promise.resolve({ jobId }) });

    expect(assigned.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.assign_supervisor");
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE install_job_items SET item_name"),
      expect.any(Array),
    );
    const userLockIndex = mocks.connection.execute.mock.calls.findIndex(
      ([query]) => typeof query === "string" && query.includes("FROM users WHERE id=? FOR UPDATE"),
    );
    const jobLockIndex = mocks.connection.execute.mock.calls.findIndex(
      ([query]) => typeof query === "string" && query.includes("SELECT id,status FROM install_jobs"),
    );
    expect(userLockIndex).toBeLessThan(jobLockIndex);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it.each(["store", "user", "intern"])(
    "denies %s from changing Main/Assistant assignments even with permission grants",
    async (role) => {
      const itemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      mocks.getCurrentUser.mockResolvedValue({ id: actorId, role });
      mocks.connection.execute.mockImplementation(async (query: string) => {
        if (query.includes("SELECT id,status FROM install_jobs")) return [[{ id: jobId, status: "progress" }], []];
        if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
          return [[{
            id: itemId,
            itemName: "Device A",
            serialNumber: "SN-001",
            department: "Ops",
            assignedUserId: "33333333-3333-4333-8333-333333333333",
            assistantUserId: null,
          }], []];
        }
        return [{ affectedRows: 1 }, []];
      });
      const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");

      const response = await PUT(createRequest([
        {
          id: itemId,
          itemName: "Device A",
          serialNumber: "SN-001",
          department: "Ops",
          assignedUserId: actorId,
        },
      ]), { params: Promise.resolve({ jobId }) });

      expect(response.status).toBe(403);
      expect(mocks.connection.rollback).toHaveBeenCalledOnce();
      expect(mocks.connection.commit).not.toHaveBeenCalled();
      expect(mocks.connection.execute).not.toHaveBeenCalledWith(
        expect.stringContaining("INSERT INTO item_assignments"),
        expect.any(Array),
      );
    },
  );
});
