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
const jobId = "11111111-1111-4111-8111-111111111111";

function createRequest(items: Record<string, unknown>[]) {
  return new Request(`http://localhost/api/jobs/${jobId}/items`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items }),
  });
}

describe("PUT /api/jobs/[jobId]/items duplicate IDs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "admin" });
    mocks.getDatabase.mockReturnValue({ getConnection: mocks.getConnection });
    mocks.getConnection.mockResolvedValue(mocks.connection);
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.validateCsrfToken.mockResolvedValue(true);
  });

  it("rejects item IDs that differ only by letter case before opening a transaction", async () => {
    const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");
    const response = await PUT(createRequest([
      { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", itemName: "Device A" },
      { id: "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA", itemName: "Device B" },
    ]), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(typeof body.error).toBe("string");
    expect(mocks.getConnection).not.toHaveBeenCalled();
    expect(mocks.connection.beginTransaction).not.toHaveBeenCalled();
  });

  it("allows multiple null IDs and lets the server generate distinct IDs", async () => {
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id FROM install_jobs")) return [[{ id: jobId }], []];
      if (query.includes("SELECT id,assigned_user_id AS assignedUserId")) return [[], []];
      return [[], []];
    });
    const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");

    const response = await PUT(createRequest([
      { id: null, itemName: "Device A" },
      { id: null, itemName: "Device B" },
    ]), { params: Promise.resolve({ jobId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.beginTransaction).toHaveBeenCalledTimes(1);
    expect(mocks.connection.commit).toHaveBeenCalledTimes(1);
    const insertedIds = mocks.connection.execute.mock.calls
      .filter(([query]) => typeof query === "string" && query.includes("INSERT INTO install_job_items"))
      .map(([, values]) => (values as unknown[])[0]);
    expect(insertedIds).toHaveLength(2);
    expect(new Set(insertedIds).size).toBe(2);
  });

  it("matches existing item and assignee IDs when casing differs", async () => {
    const itemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id FROM install_jobs")) {
        return [[{ id: jobId }], []];
      }
      if (query.includes("SELECT id,assigned_user_id AS assignedUserId")) {
        return [[{ id: itemId.toUpperCase(), assignedUserId: actorId.toUpperCase() }], []];
      }
      if (query.includes("SELECT u.id FROM users")) {
        return [[{ id: actorId }], []];
      }
      return [[], []];
    });

    const { PUT } = await import("@/app/api/jobs/[jobId]/items/route");

    const response = await PUT(createRequest([
      {
        id: itemId.toUpperCase(),
        itemName: "Device A",
        assignedUserId: actorId.toUpperCase(),
      },
    ]), { params: Promise.resolve({ jobId }) });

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
});
