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
const formUrl = "https://forms.office.com/r/example";

describe("/api/reports/install", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role: "technician" });
    mocks.getDatabase.mockReturnValue({
      execute: mocks.execute,
      getConnection: vi.fn(async () => mocks.connection),
    });
    mocks.execute.mockReset();
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.writeAuditLog.mockResolvedValue(undefined);
    mocks.validateCsrfToken.mockResolvedValue(true);
    mocks.connection.execute.mockReset();
    mocks.execute.mockReset();
  });

  it("returns Report sessions for Intern without Assistant scoping", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role: "intern" });
    mocks.execute.mockResolvedValue([[{ id: "visible-report" }], []]);
    const { GET } = await import("@/app/api/reports/install/route");

    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ reports: [{ id: "visible-report" }] });
    expect(mocks.execute).toHaveBeenCalledOnce();
    expect(mocks.execute.mock.calls[0][0]).not.toContain("AND ia.assistant_assignee_id=?");
    expect(mocks.execute.mock.calls[0][0]).not.toContain("rs.submitted_by=?");
    expect(mocks.execute.mock.calls[0][1]).toEqual([]);
  });

  it.each(["waiting", "progress", "done"])(
    "creates a pending Forms session for a completed S/N when the SO is %s",
    async (jobStatus) => {
      mocks.connection.execute
        .mockResolvedValueOnce([[
          {
            serialNumber: "SN-001",
            itemName: "Device",
            jobNumber: "JOB-001",
            itemStatus: "done",
            jobStatus,
            jobDeletedAt: null,
            mainAssigneeId: userId,
            assistantAssigneeId: null,
          },
        ], []])
        .mockResolvedValueOnce([[], []])
        .mockResolvedValueOnce([{ affectedRows: 1 }, []]);

      const { POST } = await import("@/app/api/reports/install/route");
      const response = await POST(new Request("http://localhost/api/reports/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ itemId, formUrl }),
      }));

      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({
        itemId,
        jobNumber: "JOB-001",
        status: "pending",
        submitted: false,
      });
      expect(mocks.connection.execute).toHaveBeenCalledWith(
        expect.stringContaining("INSERT INTO report_sessions"),
        expect.arrayContaining([itemId, formUrl, "SN-001"]),
      );
      expect(mocks.connection.execute.mock.calls[0][0]).not.toContain("j.status");
      expect(mocks.connection.commit).toHaveBeenCalledOnce();
    },
  );

  it("allows the Head Technician supervising the job to open a Forms session", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role: "head_technician" });
    mocks.connection.execute
      .mockResolvedValueOnce([[
        {
          serialNumber: "SN-001",
          itemName: "Device",
          jobNumber: "JOB-001",
          supervisorId: userId,
          itemStatus: "done",
          jobDeletedAt: null,
          mainAssigneeId: null,
          assistantAssigneeId: null,
        },
      ], []])
      .mockResolvedValueOnce([[], []])
      .mockResolvedValueOnce([{ affectedRows: 1 }, []]);

    const { POST } = await import("@/app/api/reports/install/route");
    const response = await POST(new Request("http://localhost/api/reports/install", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId, formUrl }),
    }));

    expect(response.status).toBe(201);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO report_sessions"),
      expect.arrayContaining([itemId, formUrl, "SN-001"]),
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("allows the assigned Assistant to open a Forms session", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role: "technician" });
    mocks.connection.execute
      .mockResolvedValueOnce([[
        {
          serialNumber: "SN-001",
          itemName: "Device",
          jobNumber: "JOB-001",
          supervisorId: null,
          itemStatus: "done",
          jobDeletedAt: null,
          mainAssigneeId: "55555555-5555-4555-8555-555555555555",
          assistantAssigneeId: userId,
        },
      ], []])
      .mockResolvedValueOnce([[], []])
      .mockResolvedValueOnce([{ affectedRows: 1 }, []]);

    const { POST } = await import("@/app/api/reports/install/route");
    const response = await POST(new Request("http://localhost/api/reports/install", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId, formUrl }),
    }));

    expect(response.status).toBe(201);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("allows Intern to open a Forms session only for an assigned Assistant S/N", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role: "intern" });
    mocks.connection.execute
      .mockResolvedValueOnce([[
        {
          serialNumber: "SN-001",
          itemName: "Device",
          jobNumber: "JOB-001",
          supervisorId: null,
          itemStatus: "done",
          jobDeletedAt: null,
          mainAssigneeId: "55555555-5555-4555-8555-555555555555",
          assistantAssigneeId: userId,
        },
      ], []])
      .mockResolvedValueOnce([[], []])
      .mockResolvedValueOnce([{ affectedRows: 1 }, []]);
    const { POST } = await import("@/app/api/reports/install/route");

    const response = await POST(new Request("http://localhost/api/reports/install", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId, formUrl }),
    }));

    expect(response.status).toBe(201);
    expect(mocks.requirePermission).toHaveBeenCalledWith(userId, "jobs.view");
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("allows Intern to open a done S/N Forms session even when assigned only as Main Technician", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role: "intern" });
    mocks.connection.execute
      .mockResolvedValueOnce([[
        {
          serialNumber: "SN-001",
          itemName: "Device",
          jobNumber: "JOB-001",
          supervisorId: null,
          itemStatus: "done",
          jobDeletedAt: null,
          mainAssigneeId: userId,
          assistantAssigneeId: null,
        },
      ], []])
      .mockResolvedValueOnce([[], []])
      .mockResolvedValueOnce([{ affectedRows: 1 }, []]);
    const { POST } = await import("@/app/api/reports/install/route");

    const response = await POST(new Request("http://localhost/api/reports/install", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId, formUrl }),
    }));

    expect(response.status).toBe(201);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("allows a Technician to open a done S/N Report without assignment or supervisory relation", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role: "technician" });
    mocks.connection.execute
      .mockResolvedValueOnce([[
        {
          serialNumber: "SN-001",
          itemName: "Device",
          jobNumber: "JOB-001",
          supervisorId: null,
          itemStatus: "done",
          jobDeletedAt: null,
          mainAssigneeId: null,
          assistantAssigneeId: null,
        },
      ], []])
      .mockResolvedValueOnce([[], []])
      .mockResolvedValueOnce([{ affectedRows: 1 }, []]);
    const { POST } = await import("@/app/api/reports/install/route");

    const response = await POST(new Request("http://localhost/api/reports/install", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId, formUrl }),
    }));

    expect(response.status).toBe(201);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it.each(["head_technician", "technician"])(
    "allows %s to open a report for an eligible completed S/N regardless of assignment",
    async (role) => {
      mocks.getCurrentUser.mockResolvedValue({ id: userId, role });
      mocks.connection.execute
        .mockResolvedValueOnce([[
          {
            serialNumber: "SN-001",
            itemName: "Device",
            jobNumber: "JOB-001",
            itemStatus: "done",
            jobDeletedAt: null,
            mainAssigneeId: role === "admin" || role === "head_technician" ? null : userId,
            assistantAssigneeId: null,
            supervisorId: role === "head_technician" ? userId : null,
          },
        ], []])
        .mockResolvedValueOnce([[], []])
        .mockResolvedValueOnce([{ affectedRows: 1 }, []]);

      const { POST } = await import("@/app/api/reports/install/route");
      const response = await POST(new Request("http://localhost/api/reports/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ itemId, formUrl }),
      }));

      expect(response.status).toBe(201);
      expect(mocks.requirePermission).toHaveBeenCalledWith(userId, "jobs.view");
      expect(mocks.connection.commit).toHaveBeenCalledOnce();
    },
  );

  it.each(["store", "user"])("rejects %s from opening an eligible completed S/N Report", async (role) => {
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role });
    const { POST } = await import("@/app/api/reports/install/route");
    const response = await POST(new Request("http://localhost/api/reports/install", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId, formUrl }),
    }));
    expect(response.status).toBe(403);
  });

  it("rejects Admin from opening an eligible completed S/N Report", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role: "admin" });
    const { POST } = await import("@/app/api/reports/install/route");
    const response = await POST(new Request("http://localhost/api/reports/install", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId, formUrl }),
    }));
    expect(response.status).toBe(403);
  });

  it("rejects non-Microsoft Forms URLs before opening a database connection", async () => {
    const { POST } = await import("@/app/api/reports/install/route");
    const response = await POST(new Request("http://localhost/api/reports/install", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId, formUrl: "https://example.test/form" }),
    }));

    expect(response.status).toBe(400);
    expect(mocks.getDatabase).not.toHaveBeenCalled();
  });
});
