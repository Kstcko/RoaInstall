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

const actorId = "22222222-2222-4222-8222-222222222222";
const jobId = "11111111-1111-4111-8111-111111111111";

describe("/api/jobs/[jobId]/status", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "technician" });
    mocks.getDatabase.mockReturnValue({ execute: mocks.execute });
    mocks.requirePermission.mockResolvedValue(undefined);
  });

  it("allows a Technician with jobs.view to read the complete status history", async () => {
    const history = Array.from({ length: 101 }, (_, index) => ({
      id: `log-${index + 1}`,
      oldStatus: "waiting",
      newStatus: "progress",
      changedAt: "2026-01-01 10:00:00",
      changedBy: "Test User",
    }));
    mocks.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT j.id FROM install_jobs j")) return [[{ id: jobId }], []];
      if (query.includes("SELECT l.id,l.old_status")) return [history, []];
      return [[], []];
    });
    const { GET } = await import("@/app/api/jobs/[jobId]/status/route");

    const response = await GET(new Request(`http://localhost/api/jobs/${jobId}/status`), {
      params: Promise.resolve({ jobId }),
    });

    expect(response.status).toBe(200);
    expect((await response.json()).history).toHaveLength(101);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.view");
  });

  it("rejects direct SO status updates because status is derived from S/N statuses", async () => {
    const { PATCH } = await import("@/app/api/jobs/[jobId]/status/route");

    const response = await PATCH();

    expect(response.status).toBe(405);
    expect(await response.json()).toEqual({
      error: "สถานะ SO คำนวณอัตโนมัติจากสถานะ S/N และไม่สามารถเปลี่ยนโดยตรงได้",
    });
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    expect(mocks.getDatabase).not.toHaveBeenCalled();
  });
});
