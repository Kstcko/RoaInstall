import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getDatabase: vi.fn(),
  execute: vi.fn(),
  requirePermission: vi.fn(),
  hasPermission: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/lib/permissions", () => ({
  hasPermission: mocks.hasPermission,
  requirePermission: mocks.requirePermission,
}));

const actorId = "22222222-2222-4222-8222-222222222222";
const otherId = "33333333-3333-4333-8333-333333333333";
const jobId = "11111111-1111-4111-8111-111111111111";

describe("GET /api/reports/jobs technician authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "technician" });
    mocks.getDatabase.mockReturnValue({ execute: mocks.execute });
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.hasPermission.mockResolvedValue(false);
    mocks.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT COUNT(*) AS total,")) {
        return [[{ total: 1, waiting: 1, progress: 0, done: 0, overdue: 0 }], []];
      }
      if (query.includes("SELECT j.id,j.job_number AS jobNumber")) {
        return [[{ id: jobId, jobNumber: "JOB-001", status: "waiting" }], []];
      }
      if (query.includes("SELECT u.id,u.display_name AS displayName")) return [[{ id: actorId, displayName: "Technician" }], []];
      if (query.includes("SELECT DISTINCT department")) return [[{ department: "IT" }], []];
      if (query.includes("SELECT job_id AS jobId")) {
        return [[{ jobId, itemNames: "Assigned device", serialNumbers: "SN-001", departments: "IT" }], []];
      }
      return [[], []];
    });
  });

  it("returns all job summaries and S/N details to the technician", async () => {
    const { GET } = await import("@/app/api/reports/jobs/route");

    const response = await GET(new Request("http://localhost/api/reports/jobs"));

    expect(response.status).toBe(200);
    const jobQuery = mocks.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("SELECT j.id,j.job_number AS jobNumber"),
    );
    expect(jobQuery?.[0]).not.toContain("scoped_assignment");
    expect(jobQuery?.[1]).toEqual([]);

    const itemQuery = mocks.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("SELECT job_id AS jobId"),
    );
    expect(itemQuery?.[0]).not.toContain("COALESCE(ia.main_assignee_id,i.assigned_user_id)=?");
    expect(itemQuery?.[1]).toEqual([jobId]);
    expect(mocks.execute).not.toHaveBeenCalledWith(
      "SELECT COUNT(*) AS total FROM install_jobs WHERE deleted_at IS NOT NULL",
    );
    expect(await response.json()).toMatchObject({
      jobs: [{ itemNames: "Assigned device" }],
      summary: { trashed: 0 },
      technicians: [{ id: actorId }],
    });
  });

  it("rejects a technician trying to filter the report by another account", async () => {
    const { GET } = await import("@/app/api/reports/jobs/route");

    const response = await GET(new Request(`http://localhost/api/reports/jobs?technician=${otherId}`));

    expect(response.status).toBe(403);
    expect(mocks.execute).not.toHaveBeenCalled();
  });
});
