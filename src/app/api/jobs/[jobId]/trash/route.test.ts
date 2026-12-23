import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  execute: vi.fn(),
  getConnection: vi.fn(),
  cookieValues: {} as Record<string, string>,
  writeAuditLog: vi.fn(),
  connection: {
    beginTransaction: vi.fn(),
    execute: vi.fn(),
    commit: vi.fn(),
    rollback: vi.fn(),
    release: vi.fn(),
  },
  role: "admin",
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db", () => ({
  getDatabase: () => ({ execute: mocks.execute, getConnection: mocks.getConnection }),
}));
vi.mock("@/lib/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = mocks.cookieValues[name];
      return value === undefined ? undefined : { value };
    },
  }),
}));

const actorId = "22222222-2222-4222-8222-222222222222";
const jobId = "11111111-1111-4111-8111-111111111111";
const csrfToken = "valid-csrf-token";

function request(method: "POST" | "PATCH" | "DELETE", includeCsrf = true) {
  return new Request(`http://localhost/api/jobs/${jobId}/trash`, {
    method,
    headers: includeCsrf ? { "x-csrf-token": csrfToken } : {},
  });
}

describe("/api/jobs/[jobId]/trash authorization and transactions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cookieValues = { csrf_token: csrfToken };
    mocks.getCurrentUser.mockImplementation(async () => ({
      id: actorId,
      role: mocks.role ?? "admin",
    }));
    mocks.role = "admin";
    mocks.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT r.code AS role,COALESCE(rp.allowed,0) AS allowed")) {
        return [[{ role: mocks.role, allowed: 1, overrideAllowed: 1 }], []];
      }
      return [[], []];
    });
    mocks.getConnection.mockResolvedValue(mocks.connection);
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id FROM install_jobs WHERE id=? AND deleted_at IS NOT NULL")) {
        return [[{ id: jobId }], []];
      }
      if (query.startsWith("UPDATE install_jobs") || query.startsWith("DELETE FROM install_jobs")) {
        return [{ affectedRows: 1 }, []];
      }
      return [[], []];
    });
    mocks.writeAuditLog.mockResolvedValue(undefined);
  });

  it.each(["admin", "store"])("%s can soft-delete an SO with the effective permission", async (role) => {
    mocks.role = role;
    const { POST } = await import("@/app/api/jobs/[jobId]/trash/route");

    const response = await POST(request("POST"), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    expect(mocks.execute).toHaveBeenCalledWith(
      expect.stringContaining("SELECT r.code AS role"),
      ["jobs.delete", actorId, "admin", "store", "user", "head_technician", "technician", "intern"],
    );
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE install_jobs SET deleted_at=UTC_TIMESTAMP(3)"),
      [actorId, actorId, jobId],
    );
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      mocks.connection, actorId, "job.trashed", "install_job", jobId,
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it.each(["admin", "store"])("%s can restore an SO with the effective permission", async (role) => {
    mocks.role = role;
    const { PATCH } = await import("@/app/api/jobs/[jobId]/trash/route");

    const response = await PATCH(request("PATCH"), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("SET deleted_at=NULL"),
      [actorId, jobId],
    );
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      mocks.connection, actorId, "job.restored", "install_job", jobId,
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it.each(["admin", "store"])("%s can permanently delete an eligible SO with the effective permission", async (role) => {
    mocks.role = role;
    const { DELETE } = await import("@/app/api/jobs/[jobId]/trash/route");

    const response = await DELETE(request("DELETE"), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 30 DAY) FOR UPDATE"),
      [jobId],
    );
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      "DELETE FROM install_jobs WHERE id=? AND deleted_at IS NOT NULL",
      [jobId],
    );
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      mocks.connection, actorId, "job.permanently_deleted", "install_job", jobId,
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it.each([
    ["head_technician", "POST"],
    ["technician", "POST"],
    ["intern", "POST"],
    ["head_technician", "PATCH"],
    ["technician", "PATCH"],
    ["intern", "PATCH"],
    ["head_technician", "DELETE"],
    ["technician", "DELETE"],
    ["intern", "DELETE"],
  ] as const)("denies %s from %s even when the database returns a User Allow", async (role, method) => {
    mocks.role = role;
    const route = await import("@/app/api/jobs/[jobId]/trash/route");
    const call = method === "POST" ? route.POST : method === "PATCH" ? route.PATCH : route.DELETE;

    const response = await call(request(method), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(403);
    expect(mocks.execute).toHaveBeenCalledOnce();
    expect(mocks.getConnection).not.toHaveBeenCalled();
    expect(mocks.connection.beginTransaction).not.toHaveBeenCalled();
  });

  it.each(["store", "user", "head_technician", "technician", "intern"])(
    "rejects direct delete and restore requests for %s with jobs.view alone",
    async (role) => {
      mocks.role = role;
      mocks.execute.mockImplementation(async (query: string) => {
        if (query.includes("SELECT r.code AS role,COALESCE(rp.allowed,0) AS allowed")) {
          return [[{ role, allowed: 0, overrideAllowed: null }], []];
        }
        return [[], []];
      });
      const route = await import("@/app/api/jobs/[jobId]/trash/route");

      const deleteResponse = await route.POST(request("POST"), { params: Promise.resolve({ jobId }) });
      const restoreResponse = await route.PATCH(request("PATCH"), { params: Promise.resolve({ jobId }) });

      expect(deleteResponse.status).toBe(403);
      expect(restoreResponse.status).toBe(403);
      expect(mocks.getConnection).not.toHaveBeenCalled();
      expect(mocks.connection.beginTransaction).not.toHaveBeenCalled();
    },
  );

  it("uses the real CSRF validator before opening a transaction", async () => {
    const { POST } = await import("@/app/api/jobs/[jobId]/trash/route");

    const response = await POST(request("POST", false), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(403);
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("rejects permanent deletion before the retention period and rolls back", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 30 DAY)")) return [[], []];
      if (query === "SELECT id FROM install_jobs WHERE id=? AND deleted_at IS NOT NULL") {
        return [[{ id: jobId }], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const { DELETE } = await import("@/app/api/jobs/[jobId]/trash/route");

    const response = await DELETE(request("DELETE"), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(409);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      "DELETE FROM install_jobs WHERE id=? AND deleted_at IS NOT NULL",
      expect.anything(),
    );
  });
});
