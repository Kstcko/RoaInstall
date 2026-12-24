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
  syncJobStatusFromItems: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/permissions", () => ({
  ASSIGNABLE_ASSISTANT_ROLE_CODES: ["head_technician", "technician", "intern"],
  ASSIGNABLE_ROLE_CODES: ["head_technician", "technician"],
  requirePermission: mocks.requirePermission,
  canAssignSupervisor: mocks.canAssignSupervisor,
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
const itemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const assigneeId = "33333333-3333-4333-8333-333333333333";
const supervisorId = "44444444-4444-4444-8444-444444444444";
const internId = "55555555-5555-4555-8555-555555555555";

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
    mocks.execute.mockImplementation(async (query: string) => {
      if (query.includes("INFORMATION_SCHEMA.COLUMNS")) return [[], []];
      return [[{ id: jobId, jobNumber: "JOB-001", customerName: null }], []];
    });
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
    const jobQuery = mocks.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("WHERE j.id=?"),
    );
    expect(jobQuery?.[0]).toContain("NULL AS customerName");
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
    mocks.canAssignSupervisor.mockImplementation((role: string) =>
      ["head_technician", "technician"].includes(role));
    mocks.writeAuditLog.mockResolvedValue(undefined);
    mocks.validateCsrfToken.mockResolvedValue(true);
    mocks.connection.execute.mockImplementation(async (query: string, values?: unknown[]) => {
      if (query.includes("SELECT job_number AS jobNumber")) return [[currentJob()], []];
      if (query.includes("FROM users WHERE id=? FOR UPDATE")) {
        return [[{
          id: String(values?.[0] ?? supervisorId),
          displayName: "Supervisor",
          isActive: 1,
          suspendedAt: null,
          deletedAt: null,
          roleId: "head-role",
        }], []];
      }
      if (query.includes("FROM roles WHERE id=? FOR UPDATE")) {
        const roleId = String(values?.[0] ?? "head-role");
        return [[{
          id: roleId,
          code: "head_technician",
          isActive: 1,
          roleCode: "head_technician",
          roleActive: 1,
        }], []];
      }
      if (query.includes("SELECT u.id FROM users u JOIN roles r")) return [[{ id: supervisorId }], []];
      return [{ affectedRows: 1 }, []];
    });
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

  it.each(["store", "user", "head_technician", "technician", "intern"])(
    "rejects direct SO edits for %s when the caller only has jobs.view",
    async (role) => {
      mocks.getCurrentUser.mockResolvedValue({ id: actorId, role });
      mocks.requirePermission.mockImplementation(async (_userId: string, permission: string) => {
        if (permission !== "jobs.view") throw new Error("FORBIDDEN");
      });
      const { PATCH } = await import("@/app/api/jobs/[jobId]/route");

      const response = await PATCH(createRequest({ jobName: "Changed SO" }), {
        params: Promise.resolve({ jobId }),
      });

      expect(response.status).toBe(403);
      if (role === "head_technician" || role === "technician") {
        expect(mocks.requirePermission).not.toHaveBeenCalledWith(actorId, "jobs.update");
      } else {
        expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.update");
      }
      expect(mocks.getConnection).not.toHaveBeenCalled();
    },
  );

  it.each(["admin", "store"])("%s retains SO field update access", async (role) => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");

    const response = await PATCH(createRequest({ jobName: "Updated SO" }), {
      params: Promise.resolve({ jobId }),
    });

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.update");
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
    const updateCall = mocks.connection.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("UPDATE install_jobs SET job_number=?"),
    );
    expect(updateCall?.[1]?.[0]).toBe("JOB-001");
  });

  it("keeps customer data writes unavailable but legacy job updates working without the optional column", async () => {
    mocks.execute.mockResolvedValue([[], []]);
    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");

    const unavailable = await PATCH(createRequest({ customerName: "Example Customer" }), {
      params: Promise.resolve({ jobId }),
    });
    expect(unavailable.status).toBe(503);
    expect(mocks.getConnection).not.toHaveBeenCalled();

    const legacyUpdate = await PATCH(createRequest({ jobName: "Legacy update", customerName: null }), {
      params: Promise.resolve({ jobId }),
    });
    expect(legacyUpdate.status).toBe(200);
    const updateCall = mocks.connection.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("UPDATE install_jobs SET"),
    );
    expect(updateCall?.[0]).not.toContain("customer_name");
  });

  it("updates Customer Name when the optional database column exists", async () => {
    mocks.execute.mockResolvedValue([[{ COLUMN_NAME: "customer_name" }], []]);
    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");

    const response = await PATCH(createRequest({ customerName: "Example Customer" }), {
      params: Promise.resolve({ jobId }),
    });

    expect(response.status).toBe(200);
    const updateCall = mocks.connection.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("UPDATE install_jobs SET"),
    );
    expect(updateCall?.[0]).toContain("customer_name=?");
    expect(updateCall?.[1]).toContain("Example Customer");
  });

  it.each(["admin", "store"])("%s can update SO details when the supplied Supervisor matches the stored value", async (role) => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");

    const response = await PATCH(createRequest({
      jobName: "Updated SO",
      supervisorId: actorId.toUpperCase(),
    }), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.update");
    expect(mocks.requirePermission).not.toHaveBeenCalledWith(actorId, "jobs.assign_supervisor");
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("does not write an unchanged Supervisor-only request", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "user" });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");

    const response = await PATCH(createRequest({ supervisorId: actorId }), {
      params: Promise.resolve({ jobId }),
    });

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).not.toHaveBeenCalledWith(actorId, "jobs.update");
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE install_jobs SET"),
      expect.anything(),
    );
  });

  it("denies Admin from changing the Supervisor", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "admin" });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");

    const response = await PATCH(createRequest({ supervisorId }), {
      params: Promise.resolve({ jobId }),
    });

    expect(response.status).toBe(403);
    expect(mocks.requirePermission).not.toHaveBeenCalledWith(actorId, "jobs.assign_supervisor");
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("denies Store from changing the Supervisor after loading the stored SO value", async () => {
    const role = "store";
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");

    const response = await PATCH(createRequest({ supervisorId }), {
      params: Promise.resolve({ jobId }),
    });

    expect(response.status).toBe(403);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("SELECT job_number AS jobNumber"),
      [jobId],
    );
    expect(mocks.requirePermission).not.toHaveBeenCalledWith(actorId, "jobs.assign_supervisor");
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE install_jobs SET"),
      expect.anything(),
    );
  });

  it("allows Head Technician to change the Supervisor only with assignment permission", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");

    const response = await PATCH(createRequest({ supervisorId }), {
      params: Promise.resolve({ jobId }),
    });

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.assign_supervisor");
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("FROM users WHERE id=? FOR UPDATE"),
      [supervisorId],
    );
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("FROM roles WHERE id=? FOR UPDATE"),
      ["head-role"],
    );
    const supervisorLockIndex = mocks.connection.execute.mock.calls.findIndex(
      ([query]) => typeof query === "string" && query.includes("FROM users WHERE id=? FOR UPDATE"),
    );
    const jobLockIndex = mocks.connection.execute.mock.calls.findIndex(
      ([query]) => typeof query === "string" && query.includes("SELECT job_number AS jobNumber"),
    );
    expect(supervisorLockIndex).toBeLessThan(jobLockIndex);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("allows Technician to assign eligible Main and Assistant users with assignment permission", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "technician" });
    mocks.connection.execute.mockImplementation(async (query: string, values?: unknown[]) => {
      if (query.includes("SELECT job_number AS jobNumber")) return [[currentJob()], []];
      if (query.includes("FROM users WHERE id=? FOR UPDATE")) {
        const id = String(values?.[0] ?? "");
        const isIntern = id === internId;
        return [[{
          id,
          displayName: isIntern ? "Intern" : "Head",
          isActive: 1,
          suspendedAt: null,
          deletedAt: null,
          roleId: isIntern ? "intern-role" : "head-role",
        }], []];
      }
      if (query.includes("FROM roles WHERE id=? FOR UPDATE")) {
        const roleId = String(values?.[0] ?? "");
        return [[{
          id: roleId,
          code: roleId === "intern-role" ? "intern" : "head_technician",
          isActive: 1,
        }], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");

    const response = await PATCH(createRequest({
      supervisorId,
      assistantId: internId,
    }), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.assign_supervisor");
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("allows Technician as Main and Intern as Assistant while preserving assigner permission checks", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    mocks.connection.execute.mockImplementation(async (query: string, values?: unknown[]) => {
      if (query.includes("SELECT job_number AS jobNumber")) return [[currentJob()], []];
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
    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");

    const response = await PATCH(createRequest({
      supervisorId,
      assistantId: internId,
    }), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.assign_supervisor");
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE install_jobs SET job_number=?"),
      expect.arrayContaining([supervisorId, "Intern"]),
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it.each(["head_technician", "technician"])(
    "rejects direct %s assignment without jobs.assign_supervisor",
    async (role) => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role });
    mocks.requirePermission.mockRejectedValue(new Error("FORBIDDEN"));
    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");

    const response = await PATCH(createRequest({ supervisorId }), {
      params: Promise.resolve({ jobId }),
    });

    expect(response.status).toBe(403);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.assign_supervisor");
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
    },
  );

  it("rejects attempts to change a stored SO number through PATCH", async () => {
    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");
    const response = await PATCH(createRequest({ jobNumber: "SO70-999" }), {
      params: Promise.resolve({ jobId }),
    });

    expect(response.status).toBe(400);
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("preserves an existing item and assignee when UUID casing differs", async () => {
    mocks.connection.execute.mockImplementation(async (query: string, values?: unknown[]) => {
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
      if (query.includes("FROM users WHERE id=? FOR UPDATE")) {
        return [[{
          id: String(values?.[0] ?? assigneeId),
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

  it("allows multiple items with the same Serial Number when item IDs are distinct", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT job_number AS jobNumber")) return [[currentJob()], []];
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) return [[], []];
      if (query.includes("SELECT id,status FROM install_job_items")) return [[], []];
      return [{ affectedRows: 1 }, []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");
    const response = await PATCH(createRequest({
      items: [
        { itemName: "Device A", serialNumber: "SN-001" },
        { itemName: "Device B", serialNumber: "SN-001" },
      ],
    }), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    const inserts = mocks.connection.execute.mock.calls.filter(([query]) =>
      typeof query === "string" && query.includes("INSERT INTO install_job_items"),
    );
    expect(inserts).toHaveLength(2);
    expect(inserts.map(([, values]) => (values as unknown[])[3])).toEqual(["SN-001", "SN-001"]);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("accepts an uppercase supervisor UUID matching a database UUID", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });

    mocks.connection.execute.mockImplementation(async (query: string, values?: unknown[]) => {
      if (query.includes("SELECT job_number AS jobNumber")) {
        return [[currentJob()], []];
      }
      if (query.includes("FROM users WHERE id=? FOR UPDATE")) {
        return [[{
          id: String(values?.[0] ?? supervisorId).toUpperCase(),
          displayName: "Supervisor",
          isActive: 1,
          suspendedAt: null,
          deletedAt: null,
          roleId: "head-role",
        }], []];
      }
      if (query.includes("FROM roles WHERE id=? FOR UPDATE")) {
        const roleId = String(values?.[0] ?? "head-role");
        return [[{
          id: roleId,
          code: "head_technician",
          isActive: 1,
          roleCode: "head_technician",
          roleActive: 1,
        }], []];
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

  it.each([
    ["store", { supervisorId }],
    ["store", { assistantId: assigneeId }],
    ["user", { supervisorId }],
    ["user", { assistantId: assigneeId }],
    ["intern", { supervisorId }],
  ])(
    "denies %s from changing assignment fields even if permission checks are mocked as granted",
    async (role, body) => {
      mocks.getCurrentUser.mockResolvedValue({ id: actorId, role });
      const { PATCH } = await import("@/app/api/jobs/[jobId]/route");
      const response = await PATCH(createRequest(body), { params: Promise.resolve({ jobId }) });

      expect(response.status).toBe(403);
      expect(mocks.connection.execute).toHaveBeenCalledWith(
        expect.stringContaining("SELECT job_number AS jobNumber"),
        [jobId],
      );
      expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    },
  );

  it("rejects an inactive assistant account after locking its user and role rows", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    mocks.connection.execute.mockImplementation(async (query: string, values?: unknown[]) => {
      if (query.includes("SELECT job_number AS jobNumber")) return [[currentJob()], []];
      if (query.includes("FROM users WHERE id=? FOR UPDATE")) {
        return [[{
          id: String(values?.[0] ?? assigneeId),
          displayName: "Inactive Technician",
          isActive: 0,
          suspendedAt: "2026-01-01",
          deletedAt: null,
          roleId: "technician-role",
        }], []];
      }
      if (query.includes("FROM roles WHERE id=? FOR UPDATE")) {
        return [[{ id: "technician-role", code: "technician", isActive: 1 }], []];
      }
      return [{ affectedRows: 1 }, []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");
    const response = await PATCH(createRequest({ assistantId: assigneeId }), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(400);
    const userLockIndex = mocks.connection.execute.mock.calls.findIndex(
      ([query]) => typeof query === "string" && query.includes("FROM users WHERE id=? FOR UPDATE"),
    );
    const roleLockIndex = mocks.connection.execute.mock.calls.findIndex(
      ([query]) => typeof query === "string" && query.includes("FROM roles WHERE id=? FOR UPDATE"),
    );
    const jobLockIndex = mocks.connection.execute.mock.calls.findIndex(
      ([query]) => typeof query === "string" && query.includes("SELECT job_number AS jobNumber"),
    );
    expect(userLockIndex).toBeGreaterThanOrEqual(0);
    expect(roleLockIndex).toBeGreaterThan(userLockIndex);
    expect(jobLockIndex).toBeGreaterThan(roleLockIndex);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it.each(["technician", "intern", "user"])(
    "blocks %s from deleting an assigned S/N through job update",
    async (role) => {
      mocks.getCurrentUser.mockResolvedValue({ id: actorId, role });
      mocks.connection.execute.mockImplementation(async (query: string) => {
        if (query.includes("SELECT job_number AS jobNumber")) return [[currentJob()], []];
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

      expect(response.status).toBe(403);
      expect(mocks.connection.commit).not.toHaveBeenCalled();
      expect(vi.mocked(saveItemAssignment)).not.toHaveBeenCalled();
    },
  );

  it("blocks Head Technician from soft-deleting an assigned S/N through job update", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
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

    expect(response.status).toBe(403);
    expect(vi.mocked(saveItemAssignment)).not.toHaveBeenCalled();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("allows Head Technician to cancel all assignments and retain the S/N", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT job_number AS jobNumber")) return [[currentJob()], []];
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
        return [[{
          id: itemId,
          itemName: "Device A",
          serialNumber: "SN-001",
          department: null,
          assignedUserId: assigneeId,
          assistantUserId: "55555555-5555-4555-8555-555555555555",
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
        department: null,
        assignedUserId: null,
        assistantUserId: null,
      }],
    }), { params: Promise.resolve({ jobId }) });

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
    "allows %s to delete an unassigned S/N through job update",
    async (role) => {
      mocks.getCurrentUser.mockResolvedValue({ id: actorId, role });
      mocks.connection.execute.mockImplementation(async (query: string) => {
        if (query.includes("SELECT job_number AS jobNumber")) return [[currentJob()], []];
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

      const { PATCH } = await import("@/app/api/jobs/[jobId]/route");
      const response = await PATCH(createRequest({ items: [] }), { params: Promise.resolve({ jobId }) });

      expect(response.status).toBe(200);
      expect(vi.mocked(saveItemAssignment)).not.toHaveBeenCalled();
    },
  );

  it.each(["admin", "store"])(
    "requires Head Technician cancellation before %s deletes an assigned S/N",
    async (role) => {
      mocks.getCurrentUser.mockResolvedValue({ id: actorId, role });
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
      const body = await response.json();

      expect(response.status).toBe(409);
      expect(body.error).toContain("Head Technician");
    },
  );

  it("rejects removing every active S/N from a Done SO through job update", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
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
    mocks.connection.execute.mockImplementation(async (query: string, values?: unknown[]) => {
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
    const userLockIndex = mocks.connection.execute.mock.calls.findIndex(
      ([query]) => typeof query === "string" && query.includes("FROM users WHERE id=? FOR UPDATE"),
    );
    const jobLockIndex = mocks.connection.execute.mock.calls.findIndex(
      ([query]) => typeof query === "string" && query.includes("SELECT job_number AS jobNumber"),
    );
    expect(userLockIndex).toBeGreaterThanOrEqual(0);
    expect(userLockIndex).toBeLessThan(jobLockIndex);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("denies Admin from assigning a newly added S/N through the SO update route", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "admin" });
    mocks.connection.execute.mockImplementation(async (query: string, values?: unknown[]) => {
      if (query.includes("SELECT job_number AS jobNumber")) return [[currentJob()], []];
      if (query.includes("SELECT i.id,i.item_name AS itemName,i.serial_number AS serialNumber")) {
        return [[], []];
      }
      if (query.includes("FROM users WHERE id=? FOR UPDATE")) {
        return [[{
          id: String(values?.[0] ?? assigneeId),
          displayName: "Technician",
          isActive: 1,
          suspendedAt: null,
          deletedAt: null,
          roleId: "technician-role",
        }], []];
      }
      if (query.includes("FROM roles WHERE id=? FOR UPDATE")) {
        return [[{
          id: "technician-role",
          code: "technician",
          isActive: 1,
          roleCode: "technician",
          roleActive: 1,
        }], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/route");

    const response = await PATCH(createRequest({
      items: [{
        itemName: "Device B",
        serialNumber: "SN-002",
        assignedUserId: assigneeId,
        assistantUserId: internId,
      }],
    }), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(403);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO install_job_items"),
      expect.any(Array),
    );
  });
});