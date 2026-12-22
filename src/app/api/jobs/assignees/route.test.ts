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
  ASSIGNABLE_ASSISTANT_ROLE_CODES: ["head_technician", "technician", "intern"],
  ASSIGNABLE_ROLE_CODES: ["head_technician", "technician"],
  getUserPermissions: mocks.getUserPermissions,
  isAssignableRoleCode: (role: string) => role === "head_technician" || role === "technician",
  isAssignableAssistantRoleCode: (role: string) =>
    role === "head_technician" || role === "technician" || role === "intern",
}));

const adminId = "22222222-2222-4222-8222-222222222222";

describe("GET /api/jobs/assignees", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: adminId, role: "head_technician" });
    mocks.getDatabase.mockReturnValue({ execute: mocks.execute });
    mocks.getUserPermissions.mockResolvedValue(["jobs.assign_supervisor"]);
  });

  it("returns Main candidates and Assistant candidates according to their separate role rules", async () => {
    mocks.execute.mockResolvedValue([[
      { id: "head-1", displayName: "Head", role: "head_technician" },
      { id: "technician-1", displayName: "Technician", role: "technician" },
      { id: "intern-1", displayName: "Intern", role: "intern" },
      { id: "store-1", displayName: "Store", role: "store" },
      { id: "admin-1", displayName: "Admin", role: "admin" },
    ], []]);
    const { GET } = await import("@/app/api/jobs/assignees/route");

    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      supervisors: [
        { id: "head-1", displayName: "Head", role: "head_technician" },
        { id: "technician-1", displayName: "Technician", role: "technician" },
      ],
      assistants: [
        { id: "head-1", displayName: "Head", role: "head_technician" },
        { id: "technician-1", displayName: "Technician", role: "technician" },
        { id: "intern-1", displayName: "Intern", role: "intern" },
      ],
    });
    expect(mocks.execute).toHaveBeenCalledWith(
      expect.stringContaining("u.suspended_at IS NULL AND u.deleted_at IS NULL"),
      ["head_technician", "technician", "intern"],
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

  it.each(["admin", "store", "user", "technician", "intern"])(
    "denies %s from listing assignment candidates even with an assignment grant",
    async (role) => {
      mocks.getCurrentUser.mockResolvedValue({ id: adminId, role });
      const { GET } = await import("@/app/api/jobs/assignees/route");

      const response = await GET();

      expect(response.status).toBe(403);
      expect(mocks.getUserPermissions).not.toHaveBeenCalled();
      expect(mocks.execute).not.toHaveBeenCalled();
    },
  );
});
