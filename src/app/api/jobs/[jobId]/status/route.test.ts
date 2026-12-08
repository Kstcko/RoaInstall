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
  writeAuditLog: vi.fn(),
  validateCsrfToken: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/lib/permissions", () => ({ requirePermission: mocks.requirePermission }));
vi.mock("@/lib/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/csrf", () => ({ validateCsrfToken: mocks.validateCsrfToken }));

const actorId = "22222222-2222-4222-8222-222222222222";
const otherUserId = "33333333-3333-4333-8333-333333333333";
const jobId = "11111111-1111-4111-8111-111111111111";

function createRequest() {
  return new Request(`http://localhost/api/jobs/${jobId}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "progress" }),
  });
}

function makeJob(supervisorId: string | null, assistantId: string | null = null) {
  return {
    status: "waiting",
    createdBy: otherUserId,
    supervisorId,
    assistantId,
    jobNumber: "JOB-001",
  };
}

describe("PATCH /api/jobs/[jobId]/status assignment authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "user" });
    mocks.getDatabase.mockReturnValue({ getConnection: mocks.getConnection });
    mocks.getConnection.mockResolvedValue(mocks.connection);
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.writeAuditLog.mockResolvedValue(undefined);
    mocks.validateCsrfToken.mockResolvedValue(true);
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("FROM install_jobs WHERE id=? AND deleted_at IS NULL FOR UPDATE")) {
        return [[makeJob(otherUserId)], []];
      }
      return [{ affectedRows: 1 }, []];
    });
  });

  it("denies a user with the status permission when not assigned to the job", async () => {
    const { PATCH } = await import("@/app/api/jobs/[jobId]/status/route");

    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(403);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.change_status");
    expect(mocks.connection.rollback).toHaveBeenCalledTimes(1);
    expect(mocks.connection.commit).not.toHaveBeenCalled();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE install_jobs SET status"),
      expect.anything(),
    );
  });

  it("allows an assigned assistant to change the job status", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("FROM install_jobs WHERE id=? AND deleted_at IS NULL FOR UPDATE")) {
        return [[makeJob(otherUserId, actorId)], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/status/route");

    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.commit).toHaveBeenCalledTimes(1);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      "UPDATE install_jobs SET status=?,updated_by_user_id=? WHERE id=?",
      ["progress", actorId, jobId],
    );
  });

  it("preserves the administrator override for unassigned jobs", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "admin" });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/status/route");

    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.commit).toHaveBeenCalledTimes(1);
  });
});
