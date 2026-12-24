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

  it.each(["admin", "store", "head_technician", "technician", "intern", "user"])(
    "applies the required eligibility and scope rules for %s",
    async (role) => {
      mocks.getCurrentUser.mockResolvedValue({ id: userId, role });
      const { GET } = await import("@/app/api/reports/install/eligible/route");

      const response = await GET();

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        eligibleItems: [{ itemId: "item-1", serialNumber: "SN-001" }],
      });
      expect(mocks.requirePermission).toHaveBeenCalledWith(userId, "jobs.view");
      const [query, values] = mocks.execute.mock.calls[0] as [string, string[]];
      expect(query).toContain("i.deleted_at IS NULL AND j.deleted_at IS NULL");
      expect(query).toContain("i.status='done'");
      expect(query).not.toContain("j.status='done'");
      expect(query).toContain("(rs.id IS NULL OR rs.status='pending')");

      if (role === "admin") {
        expect(query).not.toContain("j.supervisor_id=?");
        expect(values).toEqual([]);
      } else if (role === "intern") {
        expect(query).toContain("AND ia.assistant_assignee_id=?");
        expect(query).not.toContain("j.supervisor_id=?");
        expect(values).toEqual([userId]);
      } else {
        expect(query).toContain("j.supervisor_id=?");
        expect(values).toEqual([userId, userId, userId, userId]);
      }

      if (role === "intern") {
        expect(query).toContain("rs.form_url AS formUrl");
        expect(query).toContain("rs.id AS reportSessionId");
        expect(query).toContain("rs.status AS reportStatus");
      } else {
        expect(query).toContain("rs.form_url AS formUrl");
      }
    },
  );
});
