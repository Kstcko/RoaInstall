import { beforeEach, describe, expect, it, vi } from "vitest";
import { deriveJobStatus, syncJobStatusFromItems } from "./job-status";

const mocks = vi.hoisted(() => ({
  writeAuditLog: vi.fn(),
}));

vi.mock("./audit", () => ({ writeAuditLog: mocks.writeAuditLog }));

const jobId = "11111111-1111-4111-8111-111111111111";
const actorId = "22222222-2222-4222-8222-222222222222";

describe("deriveJobStatus", () => {
  it.each([
    [[], "waiting"],
    [["waiting", "waiting"], "waiting"],
    [["waiting", "progress"], "progress"],
    [["waiting", "done"], "progress"],
    [["done", "done"], "done"],
  ] as const)("derives %s as %s", (statuses, expected) => {
    expect(deriveJobStatus(statuses)).toBe(expected);
  });
});

describe("syncJobStatusFromItems", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("updates SO status, history, notifications, and audit when S/N statuses change the aggregate", async () => {
    const execute = vi.fn(async (query: string) => {
      if (query.includes("FROM install_jobs WHERE id=?")) {
        return [[{
          status: "waiting",
          createdBy: "creator-id",
          supervisorId: "main-id",
          jobNumber: "SO-001",
        }], []];
      }
      if (query.includes("FROM install_job_items i")) {
        return [[
          { status: "done", mainAssigneeId: "main-id", assistantAssigneeId: "assistant-id" },
          { status: "waiting", mainAssigneeId: "other-main", assistantAssigneeId: null },
        ], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const connection = { execute } as unknown as Parameters<typeof syncJobStatusFromItems>[0];

    await expect(syncJobStatusFromItems(connection, jobId, actorId)).resolves.toBe("progress");

    expect(execute).toHaveBeenCalledWith(
      "UPDATE install_jobs SET status=?,updated_by=? WHERE id=?",
      ["progress", actorId, jobId],
    );
    expect(execute).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO job_status_logs"),
      expect.arrayContaining([jobId, "waiting", "progress", actorId, "SO-001"]),
    );
    expect(execute).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO user_notifications"),
      expect.arrayContaining(["creator-id", "สถานะงานมีการเปลี่ยนแปลง", "งาน SO-001 เปลี่ยนเป็น progress"]),
    );
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      connection,
      actorId,
      "job.status_changed",
      "install_job",
      jobId,
      { oldStatus: "waiting", newStatus: "progress" },
    );
  });

  it("does not create duplicate SO history when the aggregate status is unchanged", async () => {
    const execute = vi.fn(async (query: string) => {
      if (query.includes("FROM install_jobs WHERE id=?")) {
        return [[{
          status: "progress",
          createdBy: "creator-id",
          supervisorId: null,
          jobNumber: "SO-001",
        }], []];
      }
      if (query.includes("FROM install_job_items i")) {
        return [[
          { status: "done", mainAssigneeId: null, assistantAssigneeId: null },
          { status: "waiting", mainAssigneeId: null, assistantAssigneeId: null },
        ], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const connection = { execute } as unknown as Parameters<typeof syncJobStatusFromItems>[0];

    await expect(syncJobStatusFromItems(connection, jobId, actorId)).resolves.toBe("progress");

    expect(execute).not.toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO job_status_logs"),
      expect.anything(),
    );
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });
});
