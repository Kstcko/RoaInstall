import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveItemAssignment } from "@/lib/item-assignments";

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
  requirePermission: vi.fn(),
  canAssignSupervisor: vi.fn(),
  writeAuditLog: vi.fn(),
  validateCsrfToken: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/permissions", () => ({
  ASSIGNABLE_ROLE_CODES: ["technician", "user"],
  requirePermission: mocks.requirePermission,
  canAssignSupervisor: mocks.canAssignSupervisor,
}));
vi.mock("@/lib/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/csrf", () => ({ validateCsrfToken: mocks.validateCsrfToken }));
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
const itemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const assigneeId = "33333333-3333-4333-8333-333333333333";
const supervisorId = "44444444-4444-4444-8444-444444444444";

function createRequest(body: Record<string, unknown>) {
  return new Request(`http://localhost/api/jobs/${jobId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("GET /api/jobs/[jobId] technician visibility", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "technician" });
    mocks.getDatabase.mockReturnValue({ execute: mocks.execute, getConnection: mocks.getConnection });
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.execute.mockResolvedValue([[{ id: jobId, jobNumber: "JOB-001" }], []]);
  });

  it("returns an SO by ID without applying assignment write scope", async () => {
    const { GET } = await import("@/app/api/jobs/[jobId]/route");

    const response = await GET(new Request(`http://localhost/api/jobs/${jobId}`), {
      params: Promise.resolve({ jobId }),
    });

    expect(response.status).toBe(200);
    expect(mocks.execute).toHaveBeenCalledWith(
      expect.stringContaining("WHERE j.id=? AND j.deleted_at IS NULL LIMIT 1"),
      [jobId],
    );
    expect(mocks.execute.mock.calls[0][0]).not.toContain("scoped_assignment");
  });
});

function currentJob() {
  return {
    jobNumber: "JOB-001",
    jobName: null,
    supervisorId: actorId,
    status: "progress",
    assistantId: null,
    createdDate: "2026-01-01",
    deliveryDate: "2026-01-02",
  };
}

describe("PATCH /api/jobs/[jobId] UUID normalization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "admin" });
    mocks.getDatabase.mockReturnValue({ execute: mocks.execute, getConnection: mocks.getConnection });
    mocks.getConnection.mockResolvedValue(mocks.connection);
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.canAssignSupervisor.mockReturnValue(true);
    mocks.writeAuditLog.mockResolvedValue(undefined);
    mocks.validateCsrfToken.mockResolvedValue(true);
  });

  it.each(["no grant", "role grant", "User Allow"])(
    "denies Head Technician SO field edits with %s",
    async () => {
      mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
      mocks.requirePermission.mockResolvedValue(undefined);
      const { PATCH } = await import("@/app/api/jobs/[jobId]/route");

      const response = await PATCH(createRequest({ jobName: "Changed SO" }), {
        params: Promise.resolve({ jobId }),
      });

      expect(response.status).toBe(403);
      expect(mocks.requirePermission).not.toHaveBeenCalledWith(actorId, "jobs.update");
      expect(mocks.getConnection).not.toHaveBeenCalled();
    },
  );

  it.each(["admin", "store"])("%s retains SO field update access", async (role) => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role });
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT job_number AS jobNumber")) return [[currentJob()], []];
      return [{ affectedRows: 1 }, []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");
    const response = await PATCH(createRequest({ jobName: "Updated SO" }), {
      params: Promise.resolve({ jobId }),
    });

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.update");
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("preserves an existing item and assignee when UUID casing differs", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT job_number AS jobNumber")) {
        return [[currentJob()], []];
      }
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
        return [[{
          id: itemId.toUpperCase(),
          serialNumber: "SN-001",
          assignedUserId: assigneeId.toUpperCase(),
          assistantUserId: null,
        }], []];
      }
      if (query.includes("SELECT u.id FROM users")) {
        return [[{ id: assigneeId }], []];
      }
      return [{ affectedRows: 1 }, []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");

    const response = await PATCH(createRequest({
      items: [{
        id: itemId.toUpperCase(),
        itemName: "Device A",
        serialNumber: "SN-001",
        assignedUserId: assigneeId.toUpperCase(),
      }],
    }), { params: Promise.resolve({ jobId }) });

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

  it("rejects duplicate item IDs that differ only by letter case", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT job_number AS jobNumber")) {
        return [[currentJob()], []];
      }
      return [[], []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");

    const response = await PATCH(createRequest({
      items: [
        { id: itemId, itemName: "Device A", serialNumber: "SN-001" },
        { id: itemId.toUpperCase(), itemName: "Device B", serialNumber: "SN-002" },
      ],
    }), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(400);
    expect(mocks.connection.rollback).toHaveBeenCalledTimes(1);
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("accepts an uppercase supervisor UUID matching a database UUID", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });

    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT job_number AS jobNumber")) {
        return [[currentJob()], []];
      }
      if (query.includes("SELECT u.id FROM users u JOIN roles r")) {
        return [[{ id: supervisorId.toUpperCase() }], []];
      }
      return [{ affectedRows: 1 }, []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");

    const response = await PATCH(createRequest({
      supervisorId: supervisorId.toUpperCase(),
    }), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.commit).toHaveBeenCalledTimes(1);
  });

  it("allows an administrator to change the supervisor", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT job_number AS jobNumber")) return [[currentJob()], []];
      if (query.includes("SELECT u.id FROM users u JOIN roles r")) return [[{ id: supervisorId }], []];
      return [{ affectedRows: 1 }, []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");
    const response = await PATCH(createRequest({ supervisorId }), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("rejects an inactive or unsupported assistant account", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT job_number AS jobNumber")) return [[currentJob()], []];
      if (query.includes("SELECT u.id,u.display_name AS displayName")) return [[], []];
      return [{ affectedRows: 1 }, []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");
    const response = await PATCH(createRequest({ assistantId: assigneeId }), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(400);
    const assistantQuery = mocks.connection.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("SELECT u.id,u.display_name AS displayName"),
    );
    expect(assistantQuery?.[0]).toContain("u.suspended_at IS NULL AND u.deleted_at IS NULL");
    expect(assistantQuery?.[1]).toEqual([assigneeId, "technician", "user"]);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("removes assignments and logs before soft-deleting an item through job update", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT job_number AS jobNumber")) return [[currentJob()], []];
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
        return [[{
          id: itemId,
          serialNumber: "SN-001",
          assignedUserId: assigneeId,
          assistantUserId: "55555555-5555-4555-8555-555555555555",
        }], []];
      }
      return [{ affectedRows: 1 }, []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");
    const response = await PATCH(createRequest({ items: [] }), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    expect(vi.mocked(saveItemAssignment).mock.calls.map((call) => call.slice(1))).toEqual([[
      itemId,
      "SN-001",
      { mainAssigneeId: null, assistantAssigneeId: null },
      actorId,
    ]]);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("deletion_source='item'"),
      expect.any(Array),
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("rejects removing every active S/N from a Done SO through job update", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT job_number AS jobNumber")) {
        return [[{ ...currentJob(), status: "done" }], []];
      }
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
        return [[{
          id: itemId,
          serialNumber: "SN-001",
          assignedUserId: assigneeId,
          assistantUserId: null,
        }], []];
      }
      return [{ affectedRows: 1 }, []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");
    const response = await PATCH(createRequest({ items: [] }), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(409);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("SET deleted_at=UTC_TIMESTAMP"),
      expect.anything(),
    );
  });

  it("rejects adding a new S/N to a Done SO through job update", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT job_number AS jobNumber")) {
        return [[{ ...currentJob(), status: "done" }], []];
      }
      if (query.includes("SELECT id,status FROM install_job_items")) {
        return [[{ id: itemId, status: "done" }], []];
      }
      return [{ affectedRows: 1 }, []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");
    const response = await PATCH(createRequest({
      items: [{ itemName: "Device B", serialNumber: "SN-002", status: "done" }],
    }), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(409);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE install_jobs SET"),
      expect.anything(),
    );
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO install_job_items"),
      expect.anything(),
    );
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("does not allow Intern to reach SO/S/N mutation even if the request is valid", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "intern" });
    mocks.requirePermission.mockRejectedValue(new Error("FORBIDDEN"));

    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");
    const response = await PATCH(createRequest({
      items: [{ id: itemId, itemName: "Device A", serialNumber: "SN-001" }],
    }), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(403);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.update");
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("allows updating a Done SO when the final active S/N list remains Done", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT job_number AS jobNumber")) {
        return [[{ ...currentJob(), status: "done" }], []];
      }
      if (query.includes("SELECT id,status FROM install_job_items")) {
        return [[{ id: itemId, status: "done" }], []];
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
      return [{ affectedRows: 1 }, []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");
    const response = await PATCH(createRequest({
      items: [{ id: itemId, itemName: "Device A", serialNumber: "SN-001" }],
    }), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("ORDER BY id FOR UPDATE"),
      [jobId],
    );
  });

  it("rejects a Done SO item list containing a non-done S/N before writing", async () => {
    const progressItemId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT job_number AS jobNumber")) {
        return [[{ ...currentJob(), status: "done" }], []];
      }
      if (query.includes("SELECT id,status FROM install_job_items")) {
        return [[
          { id: itemId, status: "done" },
          { id: progressItemId, status: "progress" },
        ], []];
      }
      return [{ affectedRows: 1 }, []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");
    const response = await PATCH(createRequest({
      items: [
        { id: itemId, itemName: "Device A", serialNumber: "SN-001" },
        { id: progressItemId, itemName: "Device B", serialNumber: "SN-002" },
      ],
    }), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(409);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE install_jobs SET"),
      expect.anything(),
    );
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("rejects item updates when the SO has been deleted", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT job_number AS jobNumber")) return [[], []];
      return [{ affectedRows: 1 }, []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");
    const response = await PATCH(createRequest({
      items: [{ id: itemId, itemName: "Device A", serialNumber: "SN-001" }],
    }), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(404);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE install_job_items"),
      expect.anything(),
    );
  });

  it("rolls back Done SO item changes when audit logging fails", async () => {
    const removedItemId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT job_number AS jobNumber")) {
        return [[{ ...currentJob(), status: "done" }], []];
      }
      if (query.includes("SELECT id,status FROM install_job_items")) {
        return [[
          { id: itemId, status: "done" },
          { id: removedItemId, status: "done" },
        ], []];
      }
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
        return [[
          {
            id: itemId,
            itemName: "Device A",
            serialNumber: "SN-001",
            department: null,
            status: "done",
            assignedUserId: null,
            assistantUserId: null,
          },
          {
            id: removedItemId,
            itemName: "Device B",
            serialNumber: "SN-002",
            department: null,
            status: "done",
            assignedUserId: null,
            assistantUserId: null,
          },
        ], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    mocks.writeAuditLog.mockRejectedValueOnce(new Error("audit write failed"));

    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");
    const response = await PATCH(createRequest({
      items: [{ id: itemId, itemName: "Device A", serialNumber: "SN-001" }],
    }), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(503);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("blocks Head Technician from changing machine details", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT job_number AS jobNumber")) return [[currentJob()], []];
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
        return [[{
          id: itemId,
          itemName: "Device A",
          serialNumber: "SN-001",
          department: "Ops",
          assignedUserId: assigneeId,
          assistantUserId: null,
        }], []];
      }
      return [{ affectedRows: 1 }, []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");
    const response = await PATCH(createRequest({
      items: [{
        id: itemId,
        itemName: "Device B",
        serialNumber: "SN-001",
        department: "Ops",
        assignedUserId: assigneeId,
      }],
    }), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(403);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE install_job_items SET item_name"),
      expect.any(Array),
    );
  });

  it("allows Head Technician assignment-only changes without writing machine details", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT job_number AS jobNumber")) return [[currentJob()], []];
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
        return [[{
          id: itemId,
          itemName: "Device A",
          serialNumber: "SN-001",
          department: "Ops",
          assignedUserId: assigneeId,
          assistantUserId: null,
        }], []];
      }
      return [{ affectedRows: 1 }, []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");
    const response = await PATCH(createRequest({
      items: [{
        id: itemId,
        itemName: "Device A",
        serialNumber: "SN-001",
        department: "Ops",
        assignedUserId: actorId,
      }],
    }), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.assign_supervisor");
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE install_job_items SET item_name"),
      expect.any(Array),
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });
});