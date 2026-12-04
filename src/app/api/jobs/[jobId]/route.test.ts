import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getDatabase: vi.fn(),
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
vi.mock("@/lib/permissions", () => ({
  requirePermission: mocks.requirePermission,
  canAssignSupervisor: mocks.canAssignSupervisor,
}));
vi.mock("@/lib/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/csrf", () => ({ validateCsrfToken: mocks.validateCsrfToken }));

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

function currentJob() {
  return {
    jobNumber: "JOB-001",
    jobName: null,
    supervisorId: null,
    assistantId: null,
    createdDate: "2026-01-01",
    deliveryDate: "2026-01-02",
  };
}

describe("PATCH /api/jobs/[jobId] UUID normalization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "admin" });
    mocks.getDatabase.mockReturnValue({ getConnection: mocks.getConnection });
    mocks.getConnection.mockResolvedValue(mocks.connection);
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.canAssignSupervisor.mockReturnValue(true);
    mocks.writeAuditLog.mockResolvedValue(undefined);
    mocks.validateCsrfToken.mockResolvedValue(true);
  });

  it("preserves an existing item and assignee when UUID casing differs", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT job_number AS jobNumber")) {
        return [[currentJob()], []];
      }
      if (query.includes("SELECT id,assigned_user_id AS assignedUserId FROM install_job_items")) {
        return [[{ id: itemId.toUpperCase(), assignedUserId: assigneeId.toUpperCase() }], []];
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
        assignedUserId: assigneeId.toUpperCase(),
      }],
    }), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.update");
    expect(mocks.requirePermission).not.toHaveBeenCalledWith(actorId, "jobs.assign_supervisor");

    const insertCall = mocks.connection.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("INSERT INTO install_job_items"),
    );

    expect(insertCall).toBeDefined();
    expect((insertCall?.[1] as unknown[])[0]).toBe(itemId);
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
        { id: itemId, itemName: "Device A" },
        { id: itemId.toUpperCase(), itemName: "Device B" },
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
      if (query.includes("SELECT u.id,r.code AS role")) {
        return [[{ id: supervisorId.toUpperCase(), role: "head_technician" }], []];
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
});