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
  canAssignSupervisor: vi.fn(),
  writeAuditLog: vi.fn(),
  validateCsrfToken: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/lib/permissions", () => ({
  ASSIGNABLE_ROLE_CODES: ["technician", "user"],
  requirePermission: mocks.requirePermission,
  canAssignSupervisor: mocks.canAssignSupervisor,
}));
vi.mock("@/lib/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/csrf", () => ({ validateCsrfToken: mocks.validateCsrfToken }));
vi.mock("@/lib/item-assignments", () => ({
  saveItemAssignment: vi.fn(),
  validateItemAssignees: vi.fn().mockResolvedValue(true),
}));

const actorId = "22222222-2222-4222-8222-222222222222";

function createRequest(items: Record<string, unknown>[], assistantId?: string) {
  return new Request("http://localhost/api/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jobNumber: "JOB-001",
      jobName: "Computer installation",
      supervisorId: actorId,
      assistantId,
      createdDate: "2026-01-01",
      deliveryDate: "2026-01-02",
      items,
    }),
  });
}

describe("POST /api/jobs S/N validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    mocks.getDatabase.mockReturnValue({ execute: mocks.execute, getConnection: mocks.getConnection });
    mocks.execute.mockResolvedValue([[{ id: actorId }], []]);
    mocks.getConnection.mockResolvedValue(mocks.connection);
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.canAssignSupervisor.mockReturnValue(true);
    mocks.writeAuditLog.mockResolvedValue(undefined);
    mocks.validateCsrfToken.mockResolvedValue(true);
    mocks.connection.execute.mockResolvedValue([{ affectedRows: 1 }, []]);
  });

  it("denies Intern SO creation before CSRF or database access", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "intern" });
    mocks.requirePermission.mockRejectedValue(new Error("FORBIDDEN"));
    const { POST } = await import("@/app/api/jobs/route");

    const response = await POST(createRequest([]));

    expect(response.status).toBe(403);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.create");
    expect(mocks.validateCsrfToken).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("creates an SO with no S/N items when the serial field is empty", async () => {
    const { POST } = await import("@/app/api/jobs/route");

    const response = await POST(createRequest([]));

    expect(response.status).toBe(201);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO install_job_items"),
      expect.anything(),
    );
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO job_status_logs"),
      expect.any(Array),
    );
  });

  it("rejects an incomplete S/N row instead of inserting a blank serial", async () => {
    const { POST } = await import("@/app/api/jobs/route");

    const response = await POST(createRequest([
      { itemName: "Device A", serialNumber: "" },
    ]));

    expect(response.status).toBe(400);
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("allows Store with jobs.create to choose a valid initial supervisor without assignment permission", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "store" });
    mocks.canAssignSupervisor.mockReturnValue(false);
    const { POST } = await import("@/app/api/jobs/route");

    const response = await POST(createRequest([]));

    expect(response.status).toBe(201);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.create");
    expect(mocks.requirePermission).not.toHaveBeenCalledWith(actorId, "jobs.assign_supervisor");
    expect(mocks.execute).toHaveBeenCalledWith(
      expect.stringContaining("r.code='head_technician'"),
      [actorId],
    );
    const supervisorQuery = mocks.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("r.code='head_technician'"),
    );
    expect(supervisorQuery?.[0]).toContain("u.suspended_at IS NULL AND u.deleted_at IS NULL");
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("rejects a suspended or unsupported job assistant", async () => {
    mocks.execute.mockImplementation(async (query: string) => {
      if (query.includes("r.code='head_technician'")) return [[{ id: actorId }], []];
      if (query.includes("r.code IN (?,?)")) return [[], []];
      return [[], []];
    });
    const { POST } = await import("@/app/api/jobs/route");

    const response = await POST(createRequest([], actorId));

    expect(response.status).toBe(400);
    const assistantQuery = mocks.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("r.code IN (?,?)"),
    );
    expect(assistantQuery?.[0]).toContain("u.suspended_at IS NULL AND u.deleted_at IS NULL");
    expect(assistantQuery?.[1]).toEqual([actorId, "technician", "user"]);
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });
});

describe("GET /api/jobs technician visibility", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "technician" });
    mocks.getDatabase.mockReturnValue({ execute: mocks.execute, getConnection: mocks.getConnection });
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT COUNT(*) AS total FROM install_jobs j")) return [[{ total: 1 }], []];
      if (query.includes("SELECT j.status,COUNT(*) AS total")) return [[{ status: "waiting", total: 1 }], []];
      if (query.includes("SELECT j.id,j.job_number AS jobNumber")) {
        return [[{ id: "job-id", status: "waiting" }], []];
      }
      if (query.includes("SELECT i.id,i.job_id AS jobId")) {
        return [[{ id: "item-id", jobId: "job-id" }], []];
      }
      return [[], []];
    });
  });

  it("returns all jobs and active S/N without applying assignment write scope", async () => {
    const { GET } = await import("@/app/api/jobs/route");

    const response = await GET(new Request("http://localhost/api/jobs"));

    expect(response.status).toBe(200);
    const jobQueries = mocks.execute.mock.calls.filter(
      ([query]) => typeof query === "string" && query.includes("FROM install_jobs j"),
    );
    expect(jobQueries.length).toBeGreaterThan(0);
    for (const [query, values] of jobQueries) {
      expect(query).not.toContain("scoped_assignment");
      expect(values).toEqual([]);
    }

    const itemQuery = mocks.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("SELECT i.id,i.job_id AS jobId"),
    );
    expect(itemQuery?.[0]).not.toContain("COALESCE(ia.main_assignee_id,i.assigned_user_id)=?");
    expect(itemQuery?.[1]).toEqual(["job-id"]);
  });
});
