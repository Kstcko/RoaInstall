import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getDatabase: vi.fn(),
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
    mocks.getDatabase.mockReturnValue({ getConnection: vi.fn(async () => mocks.connection) });
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.writeAuditLog.mockResolvedValue(undefined);
    mocks.validateCsrfToken.mockResolvedValue(true);
    mocks.connection.execute.mockReset();
  });

  it("creates a pending Forms session without claiming submission", async () => {
    mocks.connection.execute
      .mockResolvedValueOnce([[
        {
          serialNumber: "SN-001",
          itemName: "Device",
          jobNumber: "JOB-001",
          itemStatus: "done",
          jobStatus: "done",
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
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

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
          jobStatus: "done",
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
