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
  requirePermission: vi.fn(),
  writeAuditLog: vi.fn(),
  validateCsrfToken: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/lib/permissions", () => ({
  requirePermission: mocks.requirePermission,
}));
vi.mock("@/lib/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/csrf", () => ({ validateCsrfToken: mocks.validateCsrfToken }));

const actorId = "22222222-2222-4222-8222-222222222222";
const otherUserId = "33333333-3333-4333-8333-333333333333";
const jobId = "11111111-1111-4111-8111-111111111111";

function createRequest(status: unknown = "progress") {
  return new Request(`http://localhost/api/jobs/${jobId}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status }),
  });
}

describe("PATCH /api/jobs/[jobId]/status assignment authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "user" });
    mocks.getDatabase.mockReturnValue({ execute: mocks.execute, getConnection: mocks.getConnection });
    mocks.getConnection.mockResolvedValue(mocks.connection);
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.writeAuditLog.mockResolvedValue(undefined);
    mocks.validateCsrfToken.mockResolvedValue(true);
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("FROM install_jobs j WHERE j.id=? AND j.deleted_at IS NULL FOR UPDATE")) {
        return [[{
          status: "waiting",
          createdBy: otherUserId,
          supervisorId: otherUserId,
          jobNumber: "JOB-001",
        }], []];
      }
      if (query.includes("FROM install_job_items i")) {
        return [[{
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          status: "progress",
          mainAssigneeId: otherUserId,
          assistantAssigneeId: null,
        }], []];
      }
      return [{ affectedRows: 1 }, []];
    });
  });

  it("allows a technician to read status history for any visible job", async () => {
    const history = Array.from({ length: 101 }, (_, index) => ({
      id: `log-${index + 1}`,
      oldStatus: "waiting",
      newStatus: "progress",
      changedAt: "2026-01-01 10:00:00",
      changedBy: "Test User",
    }));
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "technician" });
    mocks.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT j.id FROM install_jobs j")) return [[{ id: jobId }], []];
      if (query.includes("SELECT l.id,l.old_status")) return [history, []];
      return [[], []];
    });
    const { GET } = await import("@/app/api/jobs/[jobId]/status/route");

    const response = await GET(new Request(`http://localhost/api/jobs/${jobId}/status`), {
      params: Promise.resolve({ jobId }),
    });

    expect(response.status).toBe(200);
    expect((await response.json()).history).toHaveLength(101);
    expect(mocks.execute).toHaveBeenCalledWith(
      expect.stringContaining("WHERE j.id=? AND j.deleted_at IS NULL LIMIT 1"),
      [jobId],
    );
    const historyQuery = mocks.execute.mock.calls.find(([query]) =>
      typeof query === "string" && query.includes("SELECT l.id,l.old_status"));
    expect(historyQuery?.[0]).not.toMatch(/\bLIMIT\s+100\b/i);
    expect(mocks.execute.mock.calls[0][0]).not.toContain("scoped_assignment");
  });

  it("denies Technician from changing the whole job status", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "technician" });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/status/route");

    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(403);
    expect(mocks.requirePermission).not.toHaveBeenCalled();
    expect(mocks.connection.rollback).not.toHaveBeenCalled();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE install_jobs SET status"),
      expect.anything(),
    );
  });

  it("rejects requests without a session", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    const { PATCH } = await import("@/app/api/jobs/[jobId]/status/route");

    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(401);
    expect(mocks.requirePermission).not.toHaveBeenCalled();
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("allows a head technician with permission to change an unassigned job status", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/status/route");

    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.commit).toHaveBeenCalledTimes(1);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      "UPDATE install_jobs SET status=?,updated_by=? WHERE id=?",
      ["progress", actorId, jobId],
    );
  });

  it("rejects a direct Head Technician SO status change with jobs.view alone", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    mocks.requirePermission.mockRejectedValue(new Error("FORBIDDEN"));
    const { PATCH } = await import("@/app/api/jobs/[jobId]/status/route");

    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(403);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.change_status");
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("rejects an invalid SO status", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/status/route");

    const response = await PATCH(createRequest("invalid"), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(400);
    expect(mocks.validateCsrfToken).not.toHaveBeenCalled();
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("continues to require CSRF validation", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    mocks.validateCsrfToken.mockResolvedValue(false);
    const { PATCH } = await import("@/app/api/jobs/[jobId]/status/route");

    const response = await PATCH(createRequest("done"), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(403);
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it.each(["admin", "store", "user", "technician", "intern"])(
    "denies %s from changing SO status even when permission checks are mocked as granted",
    async (role) => {
      mocks.getCurrentUser.mockResolvedValue({ id: actorId, role });
      const { PATCH } = await import("@/app/api/jobs/[jobId]/status/route");

      const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId }) });

      expect(response.status).toBe(403);
      expect(mocks.getConnection).not.toHaveBeenCalled();
    },
  );

  it("denies Technician SO status changes even when assigned", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "technician" });
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("FROM install_jobs j WHERE j.id=? AND j.deleted_at IS NULL FOR UPDATE")) {
        return [[{
          status: "waiting",
          createdBy: otherUserId,
          supervisorId: otherUserId,
          jobNumber: "JOB-001",
        }], []];
      }
      if (query.includes("FROM install_job_items i")) {
        return [[{
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          status: "waiting",
          mainAssigneeId: actorId,
          assistantAssigneeId: null,
        }], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/status/route");

    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(403);
    expect(mocks.connection.execute).not.toHaveBeenCalled();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("blocks closing an SO with no active S/N items", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("FROM install_jobs j WHERE j.id=? AND j.deleted_at IS NULL FOR UPDATE")) {
        return [[{
          status: "progress",
          createdBy: otherUserId,
          supervisorId: otherUserId,
          jobNumber: "JOB-001",
        }], []];
      }
      if (query.includes("FROM install_job_items i")) return [[], []];
      return [{ affectedRows: 1 }, []];
    });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/status/route");

    const response = await PATCH(createRequest("done"), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(409);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("blocks closing an SO while any active S/N is unfinished", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("FROM install_jobs j WHERE j.id=? AND j.deleted_at IS NULL FOR UPDATE")) {
        return [[{
          status: "progress",
          createdBy: otherUserId,
          supervisorId: otherUserId,
          jobNumber: "JOB-001",
        }], []];
      }
      if (query.includes("FROM install_job_items i")) {
        return [[
          { id: "item-done", status: "done", mainAssigneeId: actorId, assistantAssigneeId: null },
          { id: "item-progress", status: "progress", mainAssigneeId: otherUserId, assistantAssigneeId: null },
        ], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/status/route");

    const response = await PATCH(createRequest("done"), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(409);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("allows closing an SO only when every active S/N is done", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("FROM install_jobs j WHERE j.id=? AND j.deleted_at IS NULL FOR UPDATE")) {
        return [[{
          status: "progress",
          createdBy: otherUserId,
          supervisorId: otherUserId,
          jobNumber: "JOB-001",
        }], []];
      }
      if (query.includes("FROM install_job_items i")) {
        return [[
          { id: "item-done-a", status: "done", mainAssigneeId: actorId, assistantAssigneeId: null },
          { id: "item-done-b", status: "done", mainAssigneeId: otherUserId, assistantAssigneeId: null },
        ], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/status/route");

    const response = await PATCH(createRequest("done"), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      "UPDATE install_jobs SET status=?,updated_by=? WHERE id=?",
      ["done", actorId, jobId],
    );
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      mocks.connection,
      actorId,
      "job.status_changed",
      "install_job",
      jobId,
      { oldStatus: "progress", newStatus: "done" },
    );
  });

  it("rejects an already-Done SO with no active S/N", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("FROM install_jobs j WHERE j.id=? AND j.deleted_at IS NULL FOR UPDATE")) {
        return [[{
          status: "done",
          createdBy: otherUserId,
          supervisorId: actorId,
          jobNumber: "JOB-001",
        }], []];
      }
      if (query.includes("FROM install_job_items i")) return [[], []];
      return [{ affectedRows: 1 }, []];
    });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/status/route");

    const response = await PATCH(createRequest("done"), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(409);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE install_jobs SET status"),
      expect.anything(),
    );
  });

  it("rejects a backwards status transition and rolls back", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("FROM install_jobs j WHERE j.id=? AND j.deleted_at IS NULL FOR UPDATE")) {
        return [[{
          status: "done",
          createdBy: otherUserId,
          supervisorId: otherUserId,
          jobNumber: "JOB-001",
        }], []];
      }
      if (query.includes("FROM install_job_items i")) return [[], []];
      return [{ affectedRows: 1 }, []];
    });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/status/route");

    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(409);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("rejects changing SO status when only Assistant is assigned", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("FROM install_jobs j WHERE j.id=? AND j.deleted_at IS NULL FOR UPDATE")) {
        return [[{
          status: "waiting",
          createdBy: otherUserId,
          supervisorId: null,
          jobNumber: "JOB-001",
        }], []];
      }
      if (query.includes("FROM install_job_items i")) {
        return [[{
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          status: "progress",
          mainAssigneeId: null,
          assistantAssigneeId: actorId,
        }], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/status/route");

    const response = await PATCH(createRequest("progress"), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "กรุณากำหนดช่างผู้รับผิดชอบก่อนเปลี่ยนสถานะงาน" });
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE install_jobs SET status"),
      expect.anything(),
    );
  });

  it("allows Head Technician with permission to change an assigned SO", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/status/route");

    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.commit).toHaveBeenCalledTimes(1);
  });
});
