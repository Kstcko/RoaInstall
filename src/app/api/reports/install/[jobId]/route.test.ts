import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getDatabase: vi.fn(),
  execute: vi.fn(),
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

const userId = "22222222-2222-4222-8222-222222222222";
const itemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("PATCH /api/reports/install/[jobId]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role: "admin" });
    mocks.getDatabase.mockReturnValue({
      execute: mocks.execute,
      getConnection: vi.fn(async () => mocks.connection),
    });
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.writeAuditLog.mockResolvedValue(undefined);
    mocks.validateCsrfToken.mockResolvedValue(true);
    mocks.connection.execute.mockReset();
    mocks.execute.mockReset();
  });

  it("allows Intern Assistant to view a Report session for a completed S/N", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role: "intern" });
    mocks.execute.mockResolvedValue([[
      {
        itemId,
        itemStatus: "done",
        assistantAssigneeId: userId,
        mainAssigneeId: "55555555-5555-4555-8555-555555555555",
        submittedBy: "55555555-5555-4555-8555-555555555555",
      },
    ], []]);

    const { GET } = await import("@/app/api/reports/install/[jobId]/route");
    const response = await GET(
      new Request(`http://localhost/api/reports/install/${itemId}`),
      { params: Promise.resolve({ jobId: itemId }) },
    );

    expect(response.status).toBe(200);
    expect(mocks.execute.mock.calls[0][0]).toContain("i.status AS itemStatus");
    expect(mocks.execute.mock.calls[0][1]).toEqual([itemId]);
  });

  it.each([
    ["Main Technician only", { itemStatus: "done", mainAssigneeId: userId, assistantAssigneeId: null }],
    ["no assignment", { itemStatus: "done", mainAssigneeId: null, assistantAssigneeId: null }],
  ])("allows Intern Report session access for done S/N %s", async (_label, assignment) => {
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role: "intern" });
    mocks.execute.mockResolvedValue([[
      {
        itemId,
        submittedBy: userId,
        supervisorId: userId,
        ...assignment,
      },
    ], []]);

    const { GET } = await import("@/app/api/reports/install/[jobId]/route");
    const response = await GET(
      new Request(`http://localhost/api/reports/install/${itemId}`),
      { params: Promise.resolve({ jobId: itemId }) },
    );

    expect(response.status).toBe(200);
  });

  it("rejects Intern Report session access when S/N is not done", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role: "intern" });
    mocks.execute.mockResolvedValue([[{
      itemId,
      submittedBy: userId,
      supervisorId: userId,
      itemStatus: "progress",
      mainAssigneeId: null,
      assistantAssigneeId: userId,
    }], []]);
    const { GET } = await import("@/app/api/reports/install/[jobId]/route");
    const response = await GET(
      new Request(`http://localhost/api/reports/install/${itemId}`),
      { params: Promise.resolve({ jobId: itemId }) },
    );
    expect(response.status).toBe(403);
  });

  it("rejects Admin from confirming a report", async () => {
    mocks.connection.execute
      .mockResolvedValueOnce([[{ id: "session-1", status: "pending", itemStatus: "done", assistantAssigneeId: null }], []])
      .mockResolvedValueOnce([{ affectedRows: 1 }, []]);

    const { PATCH } = await import("@/app/api/reports/install/[jobId]/route");
    const response = await PATCH(new Request(`http://localhost/api/reports/install/${itemId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ responseReference: "response-123" }),
    }), { params: Promise.resolve({ jobId: itemId }) });

    expect(response.status).toBe(403);
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("allows Intern to confirm a completed S/N Report without Assistant assignment", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role: "intern" });
    mocks.connection.execute
      .mockResolvedValueOnce([[
        {
          id: "session-1",
          status: "pending",
          itemStatus: "done",
          assistantAssigneeId: userId,
        },
      ], []])
      .mockResolvedValueOnce([{ affectedRows: 1 }, []]);

    const { PATCH } = await import("@/app/api/reports/install/[jobId]/route");
    const response = await PATCH(new Request(`http://localhost/api/reports/install/${itemId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ responseReference: "response-123" }),
    }), { params: Promise.resolve({ jobId: itemId }) });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, submitted: true });
    expect(mocks.requirePermission).toHaveBeenCalledWith(userId, "jobs.view");
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("allows Intern to confirm a completed S/N even when another user is Assistant", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role: "intern" });
    mocks.connection.execute
      .mockResolvedValueOnce([[
        {
          id: "session-1",
          status: "pending",
          itemStatus: "done",
          assistantAssigneeId: "55555555-5555-4555-8555-555555555555",
        },
      ], []])
      .mockResolvedValueOnce([{ affectedRows: 1 }, []]);

    const { PATCH } = await import("@/app/api/reports/install/[jobId]/route");
    const response = await PATCH(new Request(`http://localhost/api/reports/install/${itemId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ responseReference: "response-123" }),
    }), { params: Promise.resolve({ jobId: itemId }) });

    expect(response.status).toBe(200);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("rejects an Intern Assistant when the S/N is no longer done", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role: "intern" });
    mocks.connection.execute.mockResolvedValueOnce([[
      {
        id: "session-1",
        status: "pending",
        itemStatus: "progress",
        assistantAssigneeId: userId,
      },
    ], []]);

    const { PATCH } = await import("@/app/api/reports/install/[jobId]/route");
    const response = await PATCH(new Request(`http://localhost/api/reports/install/${itemId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ responseReference: "response-123" }),
    }), { params: Promise.resolve({ jobId: itemId }) });

    expect(response.status).toBe(409);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });
});
