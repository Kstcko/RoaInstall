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
  syncJobStatusFromItems: vi.fn(),
  validateCsrfToken: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/lib/permissions", () => ({ requirePermission: mocks.requirePermission }));
vi.mock("@/lib/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/job-status", () => ({ syncJobStatusFromItems: mocks.syncJobStatusFromItems }));
vi.mock("@/lib/csrf", () => ({ validateCsrfToken: mocks.validateCsrfToken }));

const actorId = "22222222-2222-4222-8222-222222222222";
const jobId = "11111111-1111-4111-8111-111111111111";
const itemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const deletionBatchId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
let jobStatus: string;
let jobDeletedAt: Date | string | null;
let itemStatus: string;
let activeItemStatuses: string[];

function createRequest() {
  return new Request(`http://localhost/api/jobs/${jobId}/items/${itemId}/restore`, { method: "PATCH" });
}

describe("PATCH /api/jobs/[jobId]/items/[itemId]/restore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    jobStatus = "progress";
    jobDeletedAt = null;
    itemStatus = "done";
    activeItemStatuses = [];
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "admin" });
    mocks.getDatabase.mockReturnValue({ getConnection: mocks.getConnection });
    mocks.getConnection.mockResolvedValue(mocks.connection);
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.writeAuditLog.mockResolvedValue(undefined);
    mocks.syncJobStatusFromItems.mockResolvedValue("progress");
    mocks.validateCsrfToken.mockResolvedValue(true);
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("FROM install_jobs j")) {
        return [[{ jobStatus, itemStatus }], []];
      }
      if (query.includes("FROM install_jobs WHERE id=? FOR UPDATE")) {
        return [[{ id: jobId, status: jobStatus, deletedAt: jobDeletedAt }], []];
      }
      if (query.includes("FROM install_job_items") && query.includes("deletion_batch_id")) {
        return [[{
          id: itemId,
          itemName: "Device A",
          serialNumber: "SN-001",
          status: itemStatus,
          deletedAt: "2026-01-01 00:00:00",
          deletedBy: actorId,
          deletionSource: "item",
          deletionBatchId,
        }], []];
      }
      if (query.includes("SELECT id,status FROM install_job_items")) {
        return [activeItemStatuses.map((status, index) => ({ id: `active-${index}`, status })), []];
      }
      if (query.startsWith("SELECT id FROM install_job_items WHERE serial_number")) return [[], []];
      if (query.startsWith("UPDATE install_job_items")) return [{ affectedRows: 1 }, []];
      return [{ affectedRows: 1 }, []];
    });
  });

  it("rejects unauthenticated requests before opening a database connection", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/restore/route");

    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(401);
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it.each(["technician", "intern"])(
    "honors the trash.restore hard deny for %s before opening a transaction",
    async (role) => {
      mocks.getCurrentUser.mockResolvedValue({ id: actorId, role });
      mocks.requirePermission.mockRejectedValue(new Error("FORBIDDEN"));
      const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/restore/route");

      const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

      expect(response.status).toBe(403);
      expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "trash.restore");
      expect(mocks.getConnection).not.toHaveBeenCalled();
    },
  );

  it("rejects a mismatched CSRF token before opening a transaction", async () => {
    mocks.validateCsrfToken.mockResolvedValue(false);
    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/restore/route");

    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(403);
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("restores only the requested item and records its deletion batch in history", async () => {
    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/restore/route");

    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "trash.restore");
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("AND deletion_batch_id=?"),
      [actorId, itemId, jobId, deletionBatchId],
    );
    const historyCall = mocks.connection.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("INSERT INTO item_progress_logs"),
    );
    expect(historyCall).toBeDefined();
    expect(JSON.parse(String((historyCall?.[1] as unknown[])[4]))).toMatchObject({
      deletionSource: "item",
      deletionBatchId,
    });
  });

  it("allows restoring a done S/N into a Done SO when the remaining active S/N are done", async () => {
    jobStatus = "done";
    activeItemStatuses = ["done"];
    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/restore/route");

    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("SELECT j.status AS jobStatus,i.status AS itemStatus"),
      [jobId, itemId, deletionBatchId],
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it.each(["waiting", "progress"])(
    "rejects restoring a %s S/N into a Done SO",
    async (status) => {
      jobStatus = "done";
      itemStatus = status;
      const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/restore/route");

      const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

      expect(response.status).toBe(409);
      expect(mocks.connection.rollback).toHaveBeenCalledOnce();
      expect(mocks.connection.commit).not.toHaveBeenCalled();
      expect(mocks.connection.execute).not.toHaveBeenCalledWith(
        expect.stringContaining("UPDATE install_job_items"),
        expect.anything(),
      );
    },
  );

  it("rejects restoring a done S/N when another active S/N is not done", async () => {
    jobStatus = "done";
    activeItemStatuses = ["progress"];
    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/restore/route");

    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(409);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("rejects restoring an item when its SO is deleted", async () => {
    jobDeletedAt = "2026-01-02 00:00:00";
    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/restore/route");

    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(409);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE install_job_items"),
      expect.anything(),
    );
  });

  it("rolls back restoration when writing the audit log fails", async () => {
    mocks.writeAuditLog.mockRejectedValueOnce(new Error("audit write failed"));
    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/restore/route");

    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(503);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("allows restoring an item when another item already has the same Serial Number", async () => {
    activeItemStatuses = ["done"];
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("FROM install_jobs j")) return [[{ jobStatus, itemStatus }], []];
      if (query.includes("FROM install_jobs WHERE id=? FOR UPDATE")) return [[{ id: jobId, deletedAt: null }], []];
      if (query.includes("FROM install_job_items") && query.includes("deletion_batch_id")) {
        return [[{
          id: itemId,
          itemName: "Device A",
          serialNumber: "SN-001",
          deletedAt: "2026-01-01 00:00:00",
          deletedBy: actorId,
          deletionSource: "item",
          deletionBatchId,
        }], []];
      }
      if (query.includes("SELECT id,status FROM install_job_items")) {
        return [activeItemStatuses.map((status, index) => ({ id: `active-${index}`, status })), []];
      }
      if (query.startsWith("SELECT id FROM install_job_items WHERE serial_number")) return [[{ id: "another-item" }], []];
      return [{ affectedRows: 1 }, []];
    });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/restore/route");

    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("WHERE serial_number=?"),
      expect.anything(),
    );
  });

  it("does not restore an item marked as deleted with its job", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("FROM install_jobs WHERE id=? FOR UPDATE")) return [[{ id: jobId, deletedAt: null }], []];
      if (query.includes("FROM install_job_items") && query.includes("deletion_batch_id")) {
        return [[{
          id: itemId,
          itemName: "Device A",
          serialNumber: "SN-001",
          deletedAt: "2026-01-01 00:00:00",
          deletedBy: actorId,
          deletionSource: "job",
          deletionBatchId,
        }], []];
      }
      return [[], []];
    });
    const { PATCH } = await import("@/app/api/jobs/[jobId]/items/[itemId]/restore/route");

    const response = await PATCH(createRequest(), { params: Promise.resolve({ jobId, itemId }) });

    expect(response.status).toBe(409);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE install_job_items"),
      expect.anything(),
    );
  });
});
