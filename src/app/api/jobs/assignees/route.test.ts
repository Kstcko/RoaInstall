import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getDatabase: vi.fn(),
  execute: vi.fn(),
  getUserPermissions: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/lib/permissions", () => ({
  ASSIGNABLE_ROLE_CODES: ["technician", "user"],
  getUserPermissions: mocks.getUserPermissions,
  isAssignableRoleCode: (role: string) => role === "technician" || role === "user",
}));

const adminId = "22222222-2222-4222-8222-222222222222";

describe("GET /api/jobs/assignees", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: adminId, role: "admin" });
    mocks.getDatabase.mockReturnValue({ execute: mocks.execute });
    mocks.getUserPermissions.mockResolvedValue(["jobs.assign_supervisor"]);
  });

  it("returns only active head technicians, technicians, and legacy users", async () => {
    mocks.execute.mockResolvedValue([[
      { id: "head-1", displayName: "Head", role: "head_technician" },
      { id: "technician-1", displayName: "Technician", role: "technician" },
      { id: "legacy-1", displayName: "Legacy", role: "user" },
      { id: "intern-1", displayName: "Intern", role: "intern" },
      { id: "store-1", displayName: "Store", role: "store" },
      { id: "admin-1", displayName: "Admin", role: "admin" },
    ], []]);
    const { GET } = await import("@/app/api/jobs/assignees/route");

    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      supervisors: [{ id: "head-1", displayName: "Head", role: "head_technician" }],
      assistants: [
        { id: "technician-1", displayName: "Technician", role: "technician" },
        { id: "legacy-1", displayName: "Legacy", role: "user" },
      ],
    });
    expect(mocks.execute).toHaveBeenCalledWith(
      expect.stringContaining("u.suspended_at IS NULL AND u.deleted_at IS NULL"),
      ["technician", "user", "head_technician"],
    );
    expect(mocks.execute.mock.calls[0][0]).toContain("r.code IN (?,?,?)");
  });

  it("requires assignment-related permissions before listing users", async () => {
    mocks.getUserPermissions.mockResolvedValue([]);
    const { GET } = await import("@/app/api/jobs/assignees/route");

    const response = await GET();

    expect(response.status).toBe(403);
    expect(mocks.execute).not.toHaveBeenCalled();
  });
});
