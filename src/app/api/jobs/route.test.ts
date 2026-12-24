import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getDatabase: vi.fn(),
  execute: vi.fn(),
  getConnection: vi.fn(),
  connection: {
    beginTransaction: vi.fn(),
    execute: vi.fn(),
    commit: vi.fn(),
    rollback: vi.fn(),
    release: vi.fn(),
  },
  saveItemAssignment: vi.fn(),
  requirePermission: vi.fn(),
  canAssignSupervisor: vi.fn(),
  writeAuditLog: vi.fn(),
  validateCsrfToken: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/lib/permissions", () => ({
  ASSIGNABLE_ASSISTANT_ROLE_CODES: ["head_technician", "technician", "intern"],
  ASSIGNABLE_ROLE_CODES: ["head_technician", "technician"],
  requirePermission: mocks.requirePermission,
  canAssignSupervisor: (role: string) => ["head_technician", "technician"].includes(role),
}));
vi.mock("@/lib/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/csrf", () => ({ validateCsrfToken: mocks.validateCsrfToken }));
vi.mock("@/lib/item-assignments", async () => {
  const actual = await vi.importActual<typeof import("@/lib/item-assignments")>("@/lib/item-assignments");
  return { ...actual, saveItemAssignment: mocks.saveItemAssignment };
});

const actorId = "22222222-2222-4222-8222-222222222222";
const otherUserId = "33333333-3333-4333-8333-333333333333";
const itemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const internId = "55555555-5555-4555-8555-555555555555";
let sequenceExists = false;
let sequenceLastNumber = 0;
let customerNameColumnExists = false;
let activeSupervisorId: string | null = actorId;
let occupiedJobNumbers = new Set<string>();
let failQuery: string | null = null;
let failWithDuplicate = false;
let deadlockQueryOnce: string | null = null;
let transactionSequenceState: {
  exists: boolean;
  lastNumber: number;
  occupiedJobNumbers: Set<string>;
} | null = null;

function createRequest(
  items: Record<string, unknown>[] = [],
  assistantId?: string,
  supervisorId = actorId,
  overrides: Record<string, unknown> = {},
) {
  return new Request("http://localhost/api/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jobName: "Computer installation",
      supervisorId,
      assistantId,
      createdDate: "2026-01-01",
      deliveryDate: "2026-01-02",
      items,
      ...overrides,
    }),
  });
}

describe("POST /api/jobs S/N validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T12:00:00.000Z"));
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "head_technician" });
    mocks.getDatabase.mockReturnValue({ execute: mocks.execute, getConnection: mocks.getConnection });
    mocks.execute.mockResolvedValue([[{ id: actorId }], []]);
    mocks.getConnection.mockResolvedValue(mocks.connection);
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.canAssignSupervisor.mockReturnValue(true);
    mocks.writeAuditLog.mockResolvedValue(undefined);
    mocks.validateCsrfToken.mockResolvedValue(true);
    sequenceExists = false;
    sequenceLastNumber = 0;
    customerNameColumnExists = false;
    activeSupervisorId = actorId;
    occupiedJobNumbers = new Set();
    failQuery = null;
    failWithDuplicate = false;
    deadlockQueryOnce = null;
    transactionSequenceState = null;
    mocks.connection.beginTransaction.mockImplementation(async () => {
      transactionSequenceState = {
        exists: sequenceExists,
        lastNumber: sequenceLastNumber,
        occupiedJobNumbers: new Set(occupiedJobNumbers),
      };
    });
    mocks.connection.rollback.mockImplementation(async () => {
      if (transactionSequenceState) {
        sequenceExists = transactionSequenceState.exists;
        sequenceLastNumber = transactionSequenceState.lastNumber;
        occupiedJobNumbers = new Set(transactionSequenceState.occupiedJobNumbers);
      }
    });
    mocks.connection.execute.mockImplementation(async (query: string, values?: unknown[]) => {
      if (deadlockQueryOnce && query.includes(deadlockQueryOnce)) {
        deadlockQueryOnce = null;
        const error = new Error("forced deadlock") as Error & { code?: string };
        error.code = "ER_LOCK_DEADLOCK";
        throw error;
      }
      if (failQuery && query.includes(failQuery)) {
        const error = new Error("forced persistence failure") as Error & { code?: string };
        if (failWithDuplicate) error.code = "ER_DUP_ENTRY";
        throw error;
      }
      if (query.includes("r.code='head_technician'")) {
        const selectedId = activeSupervisorId;
        return [selectedId ? [{ id: selectedId }] : [], []];
      }
      if (query.includes("FROM users WHERE id=? FOR UPDATE")) {
        const selectedId = String(values?.[0] ?? "").toLowerCase();
        const isSupervisor = selectedId === activeSupervisorId?.toLowerCase() || selectedId === actorId;
        const isIntern = selectedId === internId;
        return [[{
          id: selectedId,
          displayName: isSupervisor ? "Supervisor" : isIntern ? "Intern" : "Assistant",
          isActive: 1,
          suspendedAt: null,
          deletedAt: null,
          roleId: isSupervisor ? "head-role" : isIntern ? "intern-role" : "technician-role",
        }], []];
      }
      if (query.includes("FROM roles WHERE id=? FOR UPDATE")) {
        const roleId = String(values?.[0] ?? "");
        return [[{
          id: roleId,
          code: roleId === "head-role"
            ? "head_technician"
            : roleId === "intern-role" ? "intern" : "technician",
          isActive: 1,
        }], []];
      }
      if (query.includes("FROM job_sequences") && query.includes("WHERE sequence_year=? AND prefix=?")) {
        return [sequenceExists ? [{
          id: "70000000-0000-4000-8000-000000002026",
          sequenceYear: 2026,
          prefix: "SO69-",
          lastNumber: sequenceLastNumber,
        }] : [], []];
      }
      if (query.includes("INSERT IGNORE INTO job_sequences")) {
        sequenceExists = true;
        return [{ affectedRows: 1 }, []];
      }
      if (query.includes("FROM job_sequences WHERE id=? FOR UPDATE")) {
        return [sequenceExists ? [{
          id: "70000000-0000-4000-8000-000000002026",
          sequenceYear: 2026,
          prefix: "SO69-",
          lastNumber: sequenceLastNumber,
        }] : [], []];
      }
      if (query.includes("SELECT job_number AS jobNumber FROM install_jobs WHERE job_number LIKE ?")) {
        const prefix = String(values?.[0] ?? "").replace(/%$/, "");
        return [[...occupiedJobNumbers]
          .filter((jobNumber) => jobNumber.startsWith(prefix))
          .map((jobNumber) => ({ jobNumber })), []];
      }
      if (query.includes("SELECT id FROM install_jobs WHERE job_number=?")) {
        return [occupiedJobNumbers.has(String(values?.[0])) ? [{ id: "existing-job" }] : [], []];
      }
      if (query.includes("UPDATE job_sequences SET last_number=?")) {
        sequenceLastNumber = Number(values?.[0]);
        return [{ affectedRows: 1 }, []];
      }
      if (query.includes("INSERT INTO install_jobs")) {
        occupiedJobNumbers.add(String(values?.[1] ?? ""));
      }
      return [{ affectedRows: 1 }, []];
    });
    mocks.execute.mockImplementation(async (query: string, values?: unknown[]) => {
      if (query.includes("INFORMATION_SCHEMA.COLUMNS")) {
        return [customerNameColumnExists ? [{ COLUMN_NAME: "customer_name" }] : [], []];
      }
      if (query.includes("FROM job_sequences") && query.includes("WHERE sequence_year=? AND prefix=?")) {
        return [sequenceExists ? [{
          id: "70000000-0000-4000-8000-000000002026",
          sequenceYear: 2026,
          prefix: "SO69-",
          lastNumber: sequenceLastNumber,
        }] : [], []];
      }
      if (query.includes("SELECT job_number AS jobNumber FROM install_jobs WHERE job_number LIKE ?")) {
        const prefix = String(values?.[0] ?? "").replace(/%$/, "");
        return [[...occupiedJobNumbers]
          .filter((jobNumber) => jobNumber.startsWith(prefix))
          .map((jobNumber) => ({ jobNumber })), []];
      }
      return [[], []];
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("denies Intern SO creation before CSRF or database access", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "intern" });
    mocks.requirePermission.mockRejectedValue(new Error("FORBIDDEN"));
    const { POST } = await import("@/app/api/jobs/route");

    const response = await POST(createRequest([]));

    expect(response.status).toBe(403);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.create");
    expect(mocks.validateCsrfToken).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("creates an SO with no S/N items when the serial field is empty", async () => {
    const { POST } = await import("@/app/api/jobs/route");

    const response = await POST(createRequest([]));
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(body.jobNumber).toBe("SO69-001");
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO install_job_items"),
      expect.anything(),
    );
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO job_status_logs"),
      expect.any(Array),
    );
    expect(mocks.connection.execute.mock.calls.find(([query]) =>
      typeof query === "string" && query.includes("INSERT INTO install_jobs"))?.[1]?.[1]).toBe("SO69-001");
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["empty", ""],
  ])("falls back to the created date when delivery date is %s", async (_label, deliveryDate) => {
    const { POST } = await import("@/app/api/jobs/route");

    const response = await POST(createRequest([], undefined, actorId, { deliveryDate }));
    const jobInsert = mocks.connection.execute.mock.calls.find(([query]) =>
      typeof query === "string" && query.includes("INSERT INTO install_jobs"),
    );

    expect(response.status).toBe(201);
    expect(jobInsert?.[1]?.[6]).toBe("2026-01-01");
  });

  it("preserves an explicitly supplied delivery date", async () => {
    const { POST } = await import("@/app/api/jobs/route");

    const response = await POST(createRequest([], undefined, actorId, { deliveryDate: "2026-01-07" }));
    const jobInsert = mocks.connection.execute.mock.calls.find(([query]) =>
      typeof query === "string" && query.includes("INSERT INTO install_jobs"),
    );

    expect(response.status).toBe(201);
    expect(jobInsert?.[1]?.[6]).toBe("2026-01-07");
  });

  it("creates an SO with S/N but no Main Technician or Assistant assignments", async () => {
    const { POST } = await import("@/app/api/jobs/route");
    const response = await POST(new Request("http://localhost/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jobName: "Computer installation",
        createdDate: "2026-01-01",
        deliveryDate: "2026-01-02",
        items: [{ itemName: "Device", serialNumber: "SN-UNASSIGNED" }],
      }),
    }));

    expect(response.status).toBe(201);
    const itemInsert = mocks.connection.execute.mock.calls.find(([query]) =>
      typeof query === "string" && query.includes("INSERT INTO install_job_items"),
    );
    expect(itemInsert?.[1]?.[3]).toBe("SN-UNASSIGNED");
    expect(itemInsert?.[1]?.[5]).toBeNull();
    expect(mocks.saveItemAssignment).not.toHaveBeenCalled();
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("allows the same Serial Number on multiple items in one SO", async () => {
    const { POST } = await import("@/app/api/jobs/route");
    const response = await POST(createRequest([
      { itemName: "Device A", serialNumber: "SN-001" },
      { itemName: "Device B", serialNumber: "SN-001" },
    ]));

    expect(response.status).toBe(201);
    const itemInserts = mocks.connection.execute.mock.calls.filter(([query]) =>
      typeof query === "string" && query.includes("INSERT INTO install_job_items"),
    );
    expect(itemInserts).toHaveLength(2);
    expect(itemInserts.map(([, values]) => (values as unknown[])[3])).toEqual(["SN-001", "SN-001"]);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("increments the first-row sequence and returns SO69-001 then SO69-002", async () => {
    const { POST } = await import("@/app/api/jobs/route");

    const first = await POST(createRequest());
    const second = await POST(createRequest());

    expect((await first.json()).jobNumber).toBe("SO69-001");
    expect((await second.json()).jobNumber).toBe("SO69-002");
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("INSERT IGNORE INTO job_sequences"),
      ["70000000-0000-4000-8000-000000002026", 2026, "SO69-"],
    );
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("WHERE id=? FOR UPDATE"),
      ["70000000-0000-4000-8000-000000002026"],
    );
  });

  it("formats 999 with three digits and expands to four digits after 999", async () => {
    sequenceExists = true;
    sequenceLastNumber = 998;
    occupiedJobNumbers = new Set(["SO69-998"]);
    const { POST } = await import("@/app/api/jobs/route");

    const nineHundredNinetyNine = await POST(createRequest());
    const oneThousand = await POST(createRequest());
    const oneThousandOne = await POST(createRequest());

    expect((await nineHundredNinetyNine.json()).jobNumber).toBe("SO69-999");
    expect((await oneThousand.json()).jobNumber).toBe("SO69-1000");
    expect((await oneThousandOne.json()).jobNumber).toBe("SO69-1001");
  });

  it("serializes concurrent first-row creates in the transaction mock", async () => {
    const state = { exists: false, lastNumber: 0, jobs: new Set<string>() };
    let lockTail = Promise.resolve();
    const acquireSequenceLock = async () => {
      const previous = lockTail;
      let release: () => void = () => {};
      lockTail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      return release;
    };
    const connections = Array.from({ length: 2 }, () => {
      let releaseSequenceLock: (() => void) | null = null;
      const connection = {
        beginTransaction: vi.fn(async () => {}),
        execute: vi.fn(async (query: string, values: unknown[] = []) => {
          if (query.includes("r.code='head_technician'")) {
            return [[{ id: actorId }], []];
          }
          if (query.includes("FROM users WHERE id=? FOR UPDATE")) {
            const selectedId = String(values[0]).toLowerCase();
            return [[{
              id: selectedId,
              displayName: "Supervisor",
              isActive: 1,
              suspendedAt: null,
              deletedAt: null,
              roleId: "head-role",
            }], []];
          }
          if (query.includes("FROM roles WHERE id=? FOR UPDATE")) {
            return [[{ id: "head-role", code: "head_technician", isActive: 1 }], []];
          }
          if (query.includes("WHERE sequence_year=? AND prefix=?")) {
            if (!state.exists) return [[], []];
            return [[{
              id: "70000000-0000-4000-8000-000000002026",
              sequenceYear: 2026,
              prefix: "SO69-",
              lastNumber: state.lastNumber,
            }], []];
          }
          if (query.includes("INSERT IGNORE INTO job_sequences")) {
            releaseSequenceLock = await acquireSequenceLock();
            state.exists = true;
            return [{ affectedRows: 1 }, []];
          }
          if (query.includes("FROM job_sequences WHERE id=? FOR UPDATE")) {
            if (!releaseSequenceLock) releaseSequenceLock = await acquireSequenceLock();
            return [[{
              id: "70000000-0000-4000-8000-000000002026",
              sequenceYear: 2026,
              prefix: "SO69-",
              lastNumber: state.lastNumber,
            }], []];
          }
          if (query.includes("SELECT job_number AS jobNumber FROM install_jobs WHERE job_number LIKE ?")) {
            const prefix = String(values[0]).replace(/%$/, "");
            return [[...state.jobs]
              .filter((jobNumber) => jobNumber.startsWith(prefix))
              .map((jobNumber) => ({ jobNumber })), []];
          }
          if (query.includes("SELECT id FROM install_jobs WHERE job_number=?")) {
            return [state.jobs.has(String(values[0])) ? [{ id: "existing" }] : [], []];
          }
          if (query.includes("UPDATE job_sequences SET last_number=?")) {
            state.lastNumber = Number(values[0]);
            return [{ affectedRows: 1 }, []];
          }
          if (query.includes("INSERT INTO install_jobs")) {
            state.jobs.add(String(values[1]));
          }
          return [{ affectedRows: 1 }, []];
        }),
        commit: vi.fn(async () => {
          releaseSequenceLock?.();
          releaseSequenceLock = null;
        }),
        rollback: vi.fn(async () => {
          releaseSequenceLock?.();
          releaseSequenceLock = null;
        }),
        release: vi.fn(),
      };
      return connection;
    });
    mocks.getConnection.mockImplementation(async () => connections.shift());
    const { POST } = await import("@/app/api/jobs/route");

    const responses = await Promise.all([
      POST(createRequest()),
      POST(createRequest()),
    ]);

    const bodies = await Promise.all(responses.map((response) => response.json()));
    expect(responses.map((response) => response.status)).toEqual([201, 201]);
    expect(bodies.map((body) => body.jobNumber).sort()).toEqual(["SO69-001", "SO69-002"]);
    expect(state.jobs.size).toBe(2);
  });

  it("skips a previously used SO number without changing that existing job", async () => {
    sequenceExists = true;
    occupiedJobNumbers = new Set(["SO69-001"]);
    const { POST } = await import("@/app/api/jobs/route");

    const response = await POST(createRequest());

    expect((await response.json()).jobNumber).toBe("SO69-002");
    expect(sequenceLastNumber).toBe(2);
    const savedNumberRead = mocks.connection.execute.mock.calls.find(
      ([query]) => typeof query === "string" &&
        query.includes("SELECT job_number AS jobNumber FROM install_jobs WHERE job_number LIKE ?"),
    );
    expect(savedNumberRead?.[0]).toContain("FOR UPDATE");
  });

  it("uses the highest saved current-year pattern number regardless of source", async () => {
    sequenceExists = true;
    sequenceLastNumber = 20;
    occupiedJobNumbers = new Set(["CUSTOM-ABC", "SO68-099"]);
    const { POST } = await import("@/app/api/jobs/route");

    const customPattern = await POST(createRequest([], undefined, actorId, { jobNumber: "SO69-050" }));
    expect(customPattern.status).toBe(201);
    expect((await customPattern.json()).jobNumber).toBe("SO69-050");

    const response = await POST(createRequest());

    expect(response.status).toBe(201);
    expect((await response.json()).jobNumber).toBe("SO69-051");
    expect(sequenceLastNumber).toBe(51);
  });

  it("accepts a unique custom SO while keeping duplicate validation", async () => {
    const { POST } = await import("@/app/api/jobs/route");
    const customRequest = () => createRequest([], undefined, actorId, { jobNumber: "CUSTOM-ABC" });

    const first = await POST(customRequest());
    expect(first.status).toBe(201);
    expect((await first.json()).jobNumber).toBe("CUSTOM-ABC");
    expect(sequenceLastNumber).toBe(0);

    occupiedJobNumbers.add("CUSTOM-ABC");
    const duplicate = await POST(customRequest());
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ error: "เลข SO ซ้ำกับข้อมูลเดิม" });
  });

  it("does not fail legacy SO creation when the customer schema is absent", async () => {
    const { POST } = await import("@/app/api/jobs/route");
    const response = await POST(createRequest([], undefined, actorId, { customerName: null }));

    expect(response.status).toBe(201);
    const insert = mocks.connection.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("INSERT INTO install_jobs"),
    );
    expect(insert?.[0]).not.toContain("customer_name");
  });

  it("refuses a non-empty customer name until the database schema is available", async () => {
    const { POST } = await import("@/app/api/jobs/route");
    const response = await POST(createRequest([], undefined, actorId, { customerName: "Example Customer" }));

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("Schema") });
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("persists Customer Name when the optional database column exists", async () => {
    customerNameColumnExists = true;
    const { POST } = await import("@/app/api/jobs/route");
    const response = await POST(createRequest([], undefined, actorId, { customerName: "Example Customer" }));

    expect(response.status).toBe(201);
    const insert = mocks.connection.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("INSERT INTO install_jobs"),
    );
    expect(insert?.[0]).toContain("customer_name");
    expect(insert?.[1]).toContain("Example Customer");
  });

  it("returns a Bangkok Buddhist-year sequence suggestion using saved matching numbers", async () => {
    sequenceExists = true;
    sequenceLastNumber = 20;
    occupiedJobNumbers = new Set(["SO69-050", "CUSTOM-ABC", "SO68-099"]);
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "store" });
    mocks.execute.mockImplementation(async (query: string, values?: unknown[]) => {
      if (query.includes("FROM job_sequences")) {
        return [[{
          id: "70000000-0000-4000-8000-000000002026",
          sequenceYear: 2026,
          prefix: "SO69-",
          lastNumber: sequenceLastNumber,
        }], []];
      }
      if (query.includes("SELECT job_number AS jobNumber FROM install_jobs WHERE job_number LIKE ?")) {
        const prefix = String(values?.[0] ?? "").replace(/%$/, "");
        return [[...occupiedJobNumbers]
          .filter((jobNumber) => jobNumber.startsWith(prefix))
          .map((jobNumber) => ({ jobNumber })), []];
      }
      return [[], []];
    });
    const { GET } = await import("@/app/api/jobs/route");

    const response = await GET(new Request("http://localhost/api/jobs?nextNumber=1"));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ jobNumber: "SO69-051" });
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.create");
    expect(mocks.requirePermission).not.toHaveBeenCalledWith(actorId, "jobs.view");
  });

  it("starts a fresh SO prefix for the next Buddhist year", async () => {
    vi.setSystemTime(new Date("2026-12-31T17:00:00.000Z"));
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "store" });
    const { GET } = await import("@/app/api/jobs/route");

    const response = await GET(new Request("http://localhost/api/jobs?nextNumber=1"));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ jobNumber: "SO70-001" });
  });

  it("uses saved matching SOs instead of a stale sequence counter", async () => {
    sequenceExists = true;
    sequenceLastNumber = 90;
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "store" });
    const { GET } = await import("@/app/api/jobs/route");

    const response = await GET(new Request("http://localhost/api/jobs?nextNumber=1"));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ jobNumber: "SO69-001" });
  });

  it.each([
    ["SO insert", "INSERT INTO install_jobs"],
    ["S/N insert", "INSERT INTO install_job_items"],
    ["assignment", "assignment"],
    ["status history", "INSERT INTO job_status_logs"],
    ["notification", "INSERT INTO user_notifications"],
    ["audit log", "audit"],
  ])("rolls back the sequence and job when %s persistence fails", async (_label, failure) => {
    const assignedItem = {
      id: itemId,
      itemName: "Device A",
      serialNumber: "SN-001",
      assignedUserId: otherUserId,
    };
    if (failure === "assignment") {
      mocks.saveItemAssignment.mockRejectedValueOnce(new Error("assignment failed"));
    } else if (failure === "audit") {
      mocks.writeAuditLog.mockRejectedValueOnce(new Error("audit failed"));
    } else {
      failQuery = failure;
    }
    const needsAssignedItem = failure.includes("install_job_items") ||
      failure === "assignment" || failure.includes("user_notifications");
    const supervisorId = failure.includes("user_notifications") ? otherUserId : actorId;
    const response = await (await import("@/app/api/jobs/route")).POST(
      createRequest(needsAssignedItem ? [assignedItem] : [], undefined, supervisorId),
    );

    expect(response.status).toBe(503);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
    expect(sequenceLastNumber).toBe(0);
  });

  it("returns a conflict for a duplicate SO number", async () => {
    failQuery = "INSERT INTO install_jobs";
    failWithDuplicate = true;
    const response = await (await import("@/app/api/jobs/route")).POST(createRequest());
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.error).toBe("เลข SO ซ้ำกับข้อมูลเดิม");
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
  });

  it("rejects an incomplete S/N row instead of inserting a blank serial", async () => {
    const { POST } = await import("@/app/api/jobs/route");

    const response = await POST(createRequest([
      { itemName: "Device A", serialNumber: "" },
    ]));

    expect(response.status).toBe(400);
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("creates an SO for Store using a server-selected active Head Technician", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "store" });
    activeSupervisorId = otherUserId;
    const { POST } = await import("@/app/api/jobs/route");

    const response = await POST(createRequest([], undefined, actorId));

    expect(response.status).toBe(201);
    expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.create");
    expect(mocks.requirePermission).not.toHaveBeenCalledWith(actorId, "jobs.assign_supervisor");
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("r.code='head_technician'"),
    );
    const supervisorQuery = mocks.connection.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("r.code='head_technician'"),
    );
    expect(supervisorQuery?.[0]).toContain("u.suspended_at IS NULL AND u.deleted_at IS NULL");
    expect(supervisorQuery?.[0]).toContain("ORDER BY u.id LIMIT 1");
    expect(supervisorQuery?.[0]).not.toContain("FOR UPDATE");
    expect(supervisorQuery?.[1]).toBeUndefined();
    const supervisorQueryIndex = mocks.connection.execute.mock.calls.findIndex(
      ([query]) => typeof query === "string" && query.includes("r.code='head_technician'"),
    );
    expect(mocks.connection.beginTransaction.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.connection.execute.mock.invocationCallOrder[supervisorQueryIndex]);
    const insertJob = mocks.connection.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("INSERT INTO install_jobs"),
    );
    expect((insertJob?.[1] as unknown[])[3]).toBe(otherUserId);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("ignores supervisorId in the request and uses the authenticated Head Technician", async () => {
    const { POST } = await import("@/app/api/jobs/route");

    const response = await POST(createRequest([], undefined, otherUserId));

    expect(response.status).toBe(201);
    const insertJob = mocks.connection.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("INSERT INTO install_jobs"),
    );
    expect((insertJob?.[1] as unknown[])[3]).toBe(actorId);
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("WHERE u.id=? AND u.is_active=1"),
      [otherUserId],
    );
  });

  it("locks all Supervisor and S/N assignees by sorted user ID before the job sequence", async () => {
    const { POST } = await import("@/app/api/jobs/route");

    const response = await POST(createRequest([
      {
        itemName: "Device",
        serialNumber: "SN-001",
        assignedUserId: otherUserId,
        assistantUserId: actorId,
      },
    ], otherUserId));

    expect(response.status).toBe(201);
    const lockCalls = mocks.connection.execute.mock.calls
      .filter(([query]) => typeof query === "string" && query.includes("FROM users WHERE id=? FOR UPDATE"));
    expect(lockCalls.map(([, values]) => (values as string[])[0])).toEqual([actorId, otherUserId]);
    const sequenceLockIndex = mocks.connection.execute.mock.calls.findIndex(
      ([query]) => typeof query === "string" && query.includes("FROM job_sequences WHERE id=? FOR UPDATE"),
    );
    const roleLockIndexes = mocks.connection.execute.mock.calls
      .map(([query], index) => typeof query === "string" && query.includes("FROM roles WHERE id=? FOR UPDATE") ? index : -1)
      .filter((index) => index >= 0);
    const lastUserLockIndex = mocks.connection.execute.mock.calls.findIndex(
      ([query]) => typeof query === "string" && query.includes("FROM users WHERE id=? FOR UPDATE"),
    );
    expect(lastUserLockIndex).toBeLessThan(sequenceLockIndex);
    expect(roleLockIndexes.length).toBeGreaterThan(0);
    expect(Math.max(...roleLockIndexes)).toBeLessThan(sequenceLockIndex);
  });

  it("accepts an Intern as Assistant but not as the Main assignee during SO creation", async () => {
    const { POST } = await import("@/app/api/jobs/route");
    const response = await POST(createRequest([{
      itemName: "Device",
      serialNumber: "SN-INTERN-ASSISTANT",
      assignedUserId: otherUserId,
      assistantUserId: internId,
    }], internId));

    expect(response.status).toBe(201);
    expect(mocks.saveItemAssignment).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      expect.any(String),
      { mainAssigneeId: otherUserId, assistantAssigneeId: internId },
      actorId,
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("rolls back all SO inserts after a deadlock and retries with the same SO identity", async () => {
    deadlockQueryOnce = "INSERT INTO user_notifications";
    const { POST } = await import("@/app/api/jobs/route");

    const response = await POST(createRequest([
      { itemName: "Device", serialNumber: "SN-001", assignedUserId: otherUserId },
    ]));

    expect(response.status).toBe(201);
    expect(mocks.connection.beginTransaction).toHaveBeenCalledTimes(2);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
    const inserts = mocks.connection.execute.mock.calls.filter(
      ([query]) => typeof query === "string" && query.includes("INSERT INTO install_jobs"),
    );
    expect(inserts).toHaveLength(2);
    expect((inserts[0][1] as unknown[])[0]).toBe((inserts[1][1] as unknown[])[0]);
  });

  it.each(["store", "user"])(
    "rejects %s from assigning a technician while creating an SO",
    async (role) => {
      mocks.getCurrentUser.mockResolvedValue({ id: actorId, role });
      const { POST } = await import("@/app/api/jobs/route");

      const response = await POST(createRequest([
        { itemName: "Device", serialNumber: "SN-001", assignedUserId: otherUserId },
      ]));

      expect(response.status).toBe(403);
      expect(mocks.getConnection).not.toHaveBeenCalled();
    },
  );

  it("rejects Admin from creating an SO with Main or Assistant assignments", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "admin" });
    const { POST } = await import("@/app/api/jobs/route");

    const response = await POST(createRequest([
      { itemName: "Device", serialNumber: "SN-001", assignedUserId: otherUserId, assistantUserId: internId },
    ], internId));

    expect(response.status).toBe(403);
    expect(mocks.requirePermission).not.toHaveBeenCalledWith(actorId, "jobs.assign_supervisor");
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("rejects Head Technician SO creation without the assignment permission", async () => {
    mocks.requirePermission.mockRejectedValue(new Error("FORBIDDEN"));
    const { POST } = await import("@/app/api/jobs/route");

    const response = await POST(createRequest([
      { itemName: "Device", serialNumber: "SN-001", assignedUserId: otherUserId },
    ]));

    expect(response.status).toBe(403);
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("rejects SO creation when no active Head Technician can be locked", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "store" });
    activeSupervisorId = null;
    const { POST } = await import("@/app/api/jobs/route");

    const response = await POST(createRequest([]));

    expect(response.status).toBe(409);
    expect(mocks.connection.beginTransaction).toHaveBeenCalledOnce();
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("ORDER BY u.id LIMIT 1"),
    );
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("rejects a suspended or unsupported job assistant", async () => {
    mocks.connection.execute.mockImplementation(async (query: string, values?: unknown[]) => {
      if (query.includes("FROM users WHERE id=? FOR UPDATE")) {
        const selectedId = String(values?.[0]).toLowerCase();
        return selectedId === actorId ? [[{
          id: actorId,
          displayName: "Supervisor",
          isActive: 1,
          suspendedAt: null,
          deletedAt: null,
          roleId: "head-role",
        }], []] : [[], []];
      }
      if (query.includes("FROM roles WHERE id=? FOR UPDATE")) {
        return [[{ id: "head-role", code: "head_technician", isActive: 1 }], []];
      }
      return [{ affectedRows: 1 }, []];
    });
    const { POST } = await import("@/app/api/jobs/route");

    const response = await POST(createRequest([], otherUserId));

    expect(response.status).toBe(400);
    const assistantQuery = mocks.connection.execute.mock.calls.find(
      ([query, values]) => typeof query === "string" &&
        query.includes("FROM users WHERE id=? FOR UPDATE") &&
        (values as string[] | undefined)?.[0] === otherUserId,
    );
    expect(assistantQuery?.[0]).toContain("suspended_at AS suspendedAt");
    expect(assistantQuery?.[0]).toContain("deleted_at AS deletedAt");
    expect(assistantQuery?.[1]).toEqual([otherUserId]);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });
});

describe("GET /api/jobs role visibility", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: actorId, role: "technician" });
    mocks.getDatabase.mockReturnValue({ execute: mocks.execute, getConnection: mocks.getConnection });
    mocks.requirePermission.mockResolvedValue(undefined);
    mocks.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT COUNT(*) AS total FROM install_jobs j")) return [[{ total: 1 }], []];
      if (query.includes("SELECT j.status,COUNT(*) AS total")) return [[{ status: "waiting", total: 1 }], []];
      if (query.includes("SELECT j.id,j.created_by AS createdById,j.job_number AS jobNumber")) {
        return [[{ id: "job-id", createdById: actorId, customerName: null, status: "waiting" }], []];
      }
      if (query.includes("SELECT i.id,i.job_id AS jobId")) {
        return [[{ id: "item-id", jobId: "job-id", status: "progress" }], []];
      }
      return [[], []];
    });
  });

  it.each(["admin", "store", "head_technician", "technician", "intern", "user"])(
    "returns all jobs and active S/N for %s without applying assignment write scope",
    async (role) => {
      mocks.getCurrentUser.mockResolvedValue({ id: actorId, role });
      const { GET } = await import("@/app/api/jobs/route");

      const response = await GET(new Request("http://localhost/api/jobs"));

      expect(response.status).toBe(200);
      expect(mocks.requirePermission).toHaveBeenCalledWith(actorId, "jobs.view");
      const body = await response.json();
      expect(body.jobs[0]).toMatchObject({
        id: "job-id",
        createdById: actorId,
        customerName: null,
        items: [{ id: "item-id", status: "progress" }],
      });
      const jobQueries = mocks.execute.mock.calls.filter(
        ([query]) => typeof query === "string" && query.includes("FROM install_jobs j"),
      );
      expect(jobQueries.length).toBeGreaterThan(0);
      for (const [query, values] of jobQueries) {
        expect(query).not.toContain("scoped_assignment");
        expect(values).toEqual([]);
      }
      const jobDataQuery = jobQueries.find(
        ([query]) => typeof query === "string" && query.includes("SELECT j.id,j.created_by AS createdById"),
      );
      expect(jobDataQuery?.[0]).toContain("NULL AS customerName");

      const itemQuery = mocks.execute.mock.calls.find(
        ([query]) => typeof query === "string" && query.includes("SELECT i.id,i.job_id AS jobId"),
      );
      expect(itemQuery?.[0]).not.toContain("COALESCE(ia.main_assignee_id,i.assigned_user_id)=?");
      expect(itemQuery?.[1]).toEqual(["job-id"]);
    },
  );
});
