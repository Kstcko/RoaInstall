import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getDatabase: vi.fn(),
  execute: vi.fn(),
  requirePermission: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/lib/permissions", () => ({ requirePermission: mocks.requirePermission }));

const userId = "22222222-2222-4222-8222-222222222222";

describe("GET /api/reports/install/eligible", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role: "intern" });
    mocks.getDatabase.mockReturnValue({ execute: mocks.execute });
    mocks.execute.mockResolvedValue([[{ itemId: "item-1", serialNumber: "SN-001" }], []]);
    mocks.requirePermission.mockResolvedValue(undefined);
  });

  it.each(["head_technician", "technician"])(
    "returns done S/N for %s regardless of assignment",
    async (role) => {
      mocks.getCurrentUser.mockResolvedValue({ id: userId, role });
      const { GET } = await import("@/app/api/reports/install/eligible/route");
      const response = await GET();
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ eligibleItems: [{ itemId: "item-1", serialNumber: "SN-001" }] });
      expect(mocks.requirePermission).toHaveBeenCalledWith(userId, "jobs.view");
      const [query, values] = mocks.execute.mock.calls[0] as [string, string[]];
      expect(query).toContain("i.status='done'");
      expect(query).not.toContain("j.supervisor_id=?");
      expect(values).toEqual([]);
    },
  );

  it("allows Intern eligibility for every done S/N", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role: "intern" });
    const { GET } = await import("@/app/api/reports/install/eligible/route");
    const response = await GET();
    expect(response.status).toBe(200);
    const [query, values] = mocks.execute.mock.calls[0] as [string, string[]];
    expect(query).toContain("i.status='done'");
    expect(query).not.toContain("ia.assistant_assignee_id=?");
    expect(values).toEqual([]);
  });

  it.each(["store", "user"])("rejects Report eligibility for %s", async (role) => {
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role });
    const { GET } = await import("@/app/api/reports/install/eligible/route");
    const response = await GET();
    expect(response.status).toBe(403);
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("rejects Admin Report eligibility", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role: "admin" });
    const { GET } = await import("@/app/api/reports/install/eligible/route");
    const response = await GET();
    expect(response.status).toBe(403);
    expect(mocks.execute).not.toHaveBeenCalled();
  });
});
