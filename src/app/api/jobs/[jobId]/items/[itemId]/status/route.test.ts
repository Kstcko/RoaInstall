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
  syncJobStatusFromItems: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/lib/permissions", () => ({ requirePermission: mocks.requirePermission }));
vi.mock("@/lib/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/csrf", () => ({ validateCsrfToken: mocks.validateCsrfToken }));
vi.mock("@/lib/job-status", () => ({ syncJobStatusFromItems: mocks.syncJobStatusFromItems }));

const actorId = "22222222-2222-4222-8222-222222222222";
const jobId = "11111111-1111-4111-8111-111111111111";
const itemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function createRequest(status: unknown = "progress") {
  return new Request(`http://localhost/api/jobs/${jobId}/items/${itemId}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status }),
  });
}

describe("PATCH /api/jobs/[jobId]/items/[itemId]/status authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "technician" });
    mocks.getDatabase.mockReturnValue({ getConnection: mocks.getConnection });
    mocks.getConnection.mockResolvedValue(mocks.connection);
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.writeAuditLog.mockResolvedValue(undefined);
    mocks.validateCsrfToken.mockResolvedValue(true);
    mocks.syncJobStatusFromItems.mockResolvedValue("progress");
    mocks.connection.execute.mockResolvedValue([[
      {
        status: "waiting",
        serialNumber: "SN-001",
        itemName: "Device",
        mainAssigneeId: "33333333-3333-4333-8333-333333333333",
        assistantAssigneeId: "44444444-4444-4444-8444-444444444444",
      },
    ], []]);
  });

  it("denies Technician from changing an unassigned S/N status", async () => {
    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/status/route");

    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(403);
    expect(mocks.getConnection).toHaveBeenCalledOnce();
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("allows an assigned assistant Technician to change S/N status", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id FROM install_jobs")) return [[{ id: jobId }], []];
      return [[{
        status: "waiting",
        serialNumber: "SN-001",
        itemName: "Device",
        mainAssigneeId: "33333333-3333-4333-8333-333333333333",
        assistantAssigneeId: actorId,
      }], []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/status/route");
    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ ok: true, status: "progress", jobStatus: "progress" });
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("allows an assigned main Technician to change S/N status", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id FROM install_jobs")) return [[{ id: jobId }], []];
      return [[{
        status: "waiting",
        serialNumber: "SN-001",
        itemName: "Device",
        mainAssigneeId: actorId,
        assistantAssigneeId: "44444444-4444-4444-8444-444444444444",
      }], []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/status/route");
    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("allows a Head Technician to change S/N status when a Main Technician is assigned", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/status/route");
    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.change_status");
    expect(mocks.syncJobStatusFromItems).toHaveBeenCalledWith(mocks.connection, jobId, actorId);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("changes S/N to Done without credentials and records the status audit", async () => {
    mocks.syncJobStatusFromItems.mockResolvedValue("done");
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id FROM install_jobs")) return [[{ id: jobId }], []];
      return [[{
        status: "progress",
        serialNumber: "SN-001",
        itemName: "Device",
        mainAssigneeId: actorId,
        assistantAssigneeId: "44444444-4444-4444-8444-444444444444",
      }], []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/status/route");
    const response = await PATCH(createRequest("done"), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, status: "done", jobStatus: "done" });
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      mocks.connection,
      actorId,
      "job.item_status_changed",
      "install_job_item",
      itemId,
      { oldStatus: "progress", newStatus: "done" },
    );
  });

  it("rejects an invalid S/N status", async () => {
    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/status/route");
    const response = await PATCH(createRequest("invalid"), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(400);
    expect(mocks.validateCsrfToken).not.toHaveBeenCalled();
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("rejects S/N status changes when CSRF validation fails", async () => {
    mocks.validateCsrfToken.mockResolvedValue(false);

    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/status/route");
    const response = await PATCH(createRequest("done"), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(403);
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("rejects a backwards S/N status transition", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id FROM install_jobs")) return [[{ id: jobId }], []];
      return [[{
        status: "waiting",
        serialNumber: "SN-001",
        itemName: "Device",
        mainAssigneeId: actorId,
        assistantAssigneeId: "44444444-4444-4444-8444-444444444444",
      }], []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/status/route");
    const response = await PATCH(createRequest("done"), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(409);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("rejects S/N status changes without a session", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);

    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/status/route");
    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(401);
    expect(mocks.requirePermission).not.toHaveBeenCalled();
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it.each(["head_technician", "technician"])(
    "requires a Main Technician before %s can change an S/N status",
    async (role) => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role });
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id FROM install_jobs")) return [[{ id: jobId }], []];
      return [[{
        status: "waiting",
        serialNumber: "SN-001",
        itemName: "Device",
        mainAssigneeId: null,
        assistantAssigneeId: role === "technician" ? actorId : null,
      }], []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/status/route");
    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "กรุณากำหนด Main Technician ก่อนเปลี่ยนสถานะ S/N",
    });
    expect(mocks.syncJobStatusFromItems).not.toHaveBeenCalled();
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
    },
  );

  it.each(["head_technician", "technician"])(
    "requires an Assistant before %s can change an S/N status",
    async (role) => {
      mocks.getCurrentUser.mockResolvedValue({ id: actorId, role });
      mocks.connection.execute.mockImplementation(async (query: string) => {
        if (query.includes("SELECT id FROM install_jobs")) return [[{ id: jobId }], []];
        return [[{
          status: "waiting",
          serialNumber: "SN-001",
          itemName: "Device",
          mainAssigneeId: actorId,
          assistantAssigneeId: null,
        }], []];
      });

      const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/status/route");
      const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        error: "กรุณากำหนด Assistant ก่อนเปลี่ยนสถานะ S/N",
      });
      expect(mocks.syncJobStatusFromItems).not.toHaveBeenCalled();
      expect(mocks.connection.rollback).toHaveBeenCalledOnce();
      expect(mocks.connection.commit).not.toHaveBeenCalled();
    },
  );

  it("rejects an intern before opening a database transaction", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "intern" });
    mocks.requirePermission.mockRejectedValue(new Error("FORBIDDEN"));

    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/status/route");
    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(403);
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it.each(["admin", "store", "user"])(
    "denies %s from changing S/N status despite mocked permission grants",
    async (role) => {
      mocks.getCurrentUser.mockResolvedValue({ id: actorId, role });
      const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/status/route");

      const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

      expect(response.status).toBe(403);
      expect(mocks.getConnection).not.toHaveBeenCalled();
    },
  );
});
