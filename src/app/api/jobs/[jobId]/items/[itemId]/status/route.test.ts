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

vi.mock("@/lib/auth", () => ({
  getCurrentUser: mocks.getCurrentUser,
  verifyPassword: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/lib/permissions", () => ({ requirePermission: mocks.requirePermission }));
vi.mock("@/lib/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/csrf", () => ({ validateCsrfToken: mocks.validateCsrfToken }));

const actorId = "22222222-2222-4222-8222-222222222222";
const jobId = "11111111-1111-4111-8111-111111111111";
const itemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function createRequest() {
  return new Request(`http://localhost/api/jobs/${jobId}/items/${itemId}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "progress" }),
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

  it("denies Technician from changing S/N status regardless of assignment", async () => {
    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/status/route");

    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(403);
    expect(mocks.getConnection).not.toHaveBeenCalled();
    expect(mocks.connection.rollback).not.toHaveBeenCalled();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("denies an assigned assistant Technician from changing S/N status", async () => {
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

    expect(response.status).toBe(403);
    expect(mocks.getConnection).not.toHaveBeenCalled();
    expect(mocks.connection.execute).not.toHaveBeenCalled();
  });

  it("denies an assigned main Technician from changing S/N status", async () => {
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

    expect(response.status).toBe(403);
    expect(mocks.getConnection).not.toHaveBeenCalled();
    expect(mocks.connection.execute).not.toHaveBeenCalled();
  });

  it("preserves the administrator override for unassigned items", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "admin" });

    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/status/route");
    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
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
});
