import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getDatabase: vi.fn(),
  execute: vi.fn(),
  requirePermission: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/lib/permissions", () => ({
  ASSIGNABLE_ASSISTANT_ROLE_CODES: ["head_technician", "technician", "intern"],
  ASSIGNABLE_ROLE_CODES: ["head_technician", "technician"],
  canAssignSupervisor: (role: string) => ["head_technician", "technician"].includes(role),
  isAssignableRoleCode: (role: string) => role === "head_technician" || role === "technician",
  isAssignableAssistantRoleCode: (role: string) =>
    role === "head_technician" || role === "technician" || role === "intern",
  requirePermission: mocks.requirePermission,
}));

const adminId = "22222222-2222-4222-8222-222222222222";

describe("GET /api/jobs/assignees", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: adminId, role: "head_technician" });
    mocks.getDatabase.mockReturnValue({ execute: mocks.execute });
    mocks.requirePermission.mockResolvedValue(undefined);
  });

  it("returns Intern only among Assistant candidates", async () => {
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
    mocks.getCurrentUser.mockResolvedValue({ id: adminId, role: "technician" });
    mocks.requirePermission.mockRejectedValue(new Error("FORBIDDEN"));
    const { GET } = await import("@/app/api/jobs/assignees/route");

    const response = await GET();

    expect(response.status).toBe(403);
    expect(mocks.requirePermission).toHaveBeenCalledWith(adminId, "jobs.assign_supervisor");
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("denies Admin from listing assignment candidates", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: adminId, role: "admin" });
    mocks.execute.mockResolvedValue([[], []]);
    const { GET } = await import("@/app/api/jobs/assignees/route");

    const response = await GET();

    expect(response.status).toBe(403);
    expect(mocks.requirePermission).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it.each(["head_technician", "technician"])(
    "allows %s to list assignment candidates with the specific permission",
    async (role) => {
      mocks.getCurrentUser.mockResolvedValue({ id: adminId, role });
      mocks.execute.mockResolvedValue([[], []]);
      const { GET } = await import("@/app/api/jobs/assignees/route");

      const response = await GET();

      expect(response.status).toBe(200);
      expect(mocks.requirePermission).toHaveBeenCalledWith(adminId, "jobs.assign_supervisor");
      expect(mocks.execute).toHaveBeenCalledOnce();
    },
  );

  it.each(["admin", "store", "user", "intern"])(
    "denies %s from listing assignment candidates even with an assignment grant",
    async (role) => {
      mocks.getCurrentUser.mockResolvedValue({ id: adminId, role });
      const { GET } = await import("@/app/api/jobs/assignees/route");

      const response = await GET();

      expect(response.status).toBe(403);
      expect(mocks.requirePermission).not.toHaveBeenCalled();
      expect(mocks.execute).not.toHaveBeenCalled();
    },
  );
});
