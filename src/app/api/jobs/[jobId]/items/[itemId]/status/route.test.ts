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
  execute: vi.fn(),
  verifyPassword: vi.fn(),
  requirePermission: vi.fn(),
  writeAuditLog: vi.fn(),
  validateCsrfToken: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  getCurrentUser: mocks.getCurrentUser,
  verifyPassword: mocks.verifyPassword,
}));
vi.mock("@/lib/db", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/lib/permissions", () => ({ requirePermission: mocks.requirePermission }));
vi.mock("@/lib/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/csrf", () => ({ validateCsrfToken: mocks.validateCsrfToken }));

const actorId = "22222222-2222-4222-8222-222222222222";
const jobId = "11111111-1111-4111-8111-111111111111";
const itemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function createRequest(status = "progress", credentials: Record<string, string> = {}) {
  return new Request(`http://localhost/api/jobs/${jobId}/items/${itemId}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status, ...credentials }),
  });
}

describe("PATCH /api/jobs/[jobId]/items/[itemId]/status authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "technician" });
    mocks.getDatabase.mockReturnValue({ execute: mocks.execute, getConnection: mocks.getConnection });
    mocks.getConnection.mockResolvedValue(mocks.connection);
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.writeAuditLog.mockResolvedValue(undefined);
    mocks.validateCsrfToken.mockResolvedValue(true);
    mocks.verifyPassword.mockResolvedValue(true);
    mocks.connection.execute.mockResolvedValue([[
      {
        status: "waiting",
        serialNumber: "SN-001",
        itemName: "Device",
        mainAssigneeId: "33333333-3333-4333-8333-333333333333",
        assistantAssigneeId: null,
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
    expect(body).toEqual({ ok: true, status: "progress" });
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
        assistantAssigneeId: null,
      }], []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/status/route");
    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("returns the confirmed Done status after reauthentication", async () => {
    mocks.execute.mockResolvedValue([[{ username: "test-user", password_hash: "hash" }], []]);
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id FROM install_jobs")) return [[{ id: jobId }], []];
      return [[{
        status: "progress",
        serialNumber: "SN-001",
        itemName: "Device",
        mainAssigneeId: actorId,
        assistantAssigneeId: null,
      }], []];
    });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/status/route");
    const response = await PATCH(
      createRequest("done", { username: "test-user", password: "valid-password" }),
      { params: Promise.resolve({ jobId, itemId }) },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, status: "done" });
    expect(mocks.verifyPassword).toHaveBeenCalledWith("valid-password", "hash");
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      mocks.connection,
      actorId,
      "job.item_status_changed",
      "install_job_item",
      itemId,
      { oldStatus: "progress", newStatus: "done", reauthenticated: true },
    );
  });

  it("rejects S/N completion with invalid credentials", async () => {
    mocks.execute.mockResolvedValue([[{ username: "test-user", password_hash: "hash" }], []]);
    mocks.verifyPassword.mockResolvedValue(false);

    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/status/route");
    const response = await PATCH(
      createRequest("done", { username: "test-user", password: "invalid-password" }),
      { params: Promise.resolve({ jobId, itemId }) },
    );

    expect(response.status).toBe(401);
    expect(mocks.verifyPassword).toHaveBeenCalledWith("invalid-password", "hash");
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("rejects S/N status changes when CSRF validation fails", async () => {
    mocks.validateCsrfToken.mockResolvedValue(false);

    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/status/route");
    const response = await PATCH(
      createRequest("done", { username: "test-user", password: "valid-password" }),
      { params: Promise.resolve({ jobId, itemId }) },
    );

    expect(response.status).toBe(403);
    expect(mocks.verifyPassword).not.toHaveBeenCalled();
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("rejects S/N status changes without a session", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);

    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/status/route");
    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(401);
    expect(mocks.requirePermission).not.toHaveBeenCalled();
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("allows a head technician with permission to change an unassigned item", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/status/route");
    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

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
