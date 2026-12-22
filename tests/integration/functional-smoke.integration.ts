import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cookies } from "next/headers";
import { GET as getSession } from "../../src/app/api/auth/session/route";
import { POST as postLogout } from "../../src/app/api/auth/logout/route";
import { GET as getJobs } from "../../src/app/api/jobs/route";
import { GET as getJob } from "../../src/app/api/jobs/[jobId]/route";
import { GET as getItems } from "../../src/app/api/jobs/[jobId]/items/route";
import { GET as getProgress } from "../../src/app/api/jobs/[jobId]/items/[itemId]/progress/route";
import { GET as getProgressHistory } from "../../src/app/api/jobs/[jobId]/items/[itemId]/progress/history/route";
import { getDatabase } from "@/lib/db";
import { getVerifiedIntegrationDatabase } from "./database";
import { IntegrationTestDataRegistry } from "./test-data";

const SESSION_COOKIE_NAME = "roainstall_session";
const CSRF_COOKIE_NAME = "csrf_token";

type SmokeFixtures = {
  userId: string;
  sessionToken: string;
  jobId: string;
  jobNumber: string;
  itemId: string;
  progressId: string;
};

let registry: IntegrationTestDataRegistry | undefined;
let fixtures: SmokeFixtures | undefined;

describe("Functional API smoke tests", () => {
  beforeAll(async () => {
    registry = await IntegrationTestDataRegistry.create();
    const database = getVerifiedIntegrationDatabase();
    expect(getDatabase()).toBe(database);

    const [roles] = await database.execute(
      "SELECT id FROM roles WHERE code=? AND is_active=1 LIMIT 1",
      ["admin"],
    );
    const role = (roles as { id: string }[])[0];
    if (!role) throw new Error("INTEGRATION_SMOKE_ACTIVE_ADMIN_ROLE_UNAVAILABLE");

    const userId = await registry.insert("users", {
      username: registry.nextFixtureKey("smoke-user"),
      email: `${registry.nextFixtureKey("smoke-email")}@example.test`,
      phone: null,
      display_name: `Integration Smoke ${registry.runId}`,
      password_hash: `integration-no-login-${registry.runId}`,
      role_id: role.id,
      is_active: true,
    });
    const sessionToken = `integration-session-${registry.runId}`;
    await registry.insert("auth_sessions", {
      user_id: userId,
      token_hash: createHash("sha256").update(sessionToken).digest("hex"),
      expires_at: new Date(Date.now() + 60 * 60 * 1000),
    });

    const jobNumber = `SMOKE-${registry.nextFixtureKey("so")}`;
    const jobId = await registry.insert("install_jobs", {
      job_number: jobNumber,
      job_name: `Integration Smoke ${registry.runId}`,
      supervisor_id: userId,
      installation_assistant_name: null,
      job_created_date: new Date().toISOString().slice(0, 10),
      delivery_date: new Date().toISOString().slice(0, 10),
      status: "waiting",
      created_by: userId,
      updated_by: userId,
    });
    const itemId = await registry.insert("install_job_items", {
      job_id: jobId,
      item_name: "Integration Smoke Item",
      serial_number: `SMOKE-${registry.runId}`,
      department: "Integration",
      status: "waiting",
      assigned_user_id: userId,
      created_by: userId,
      updated_by: userId,
    });
    const progressId = await registry.insert("item_progress", {
      item_id: itemId,
      task_name: "Integration Smoke Progress",
      task_description: "Registry-owned read fixture",
      status: "waiting",
      assigned_user_id: null,
      created_by: userId,
      updated_by: userId,
    });
    await registry.insert("item_progress_logs", {
      progress_id: progressId,
      item_id: itemId,
      serial_number_snapshot: `SMOKE-${registry.runId}`,
      task_name_snapshot: "Integration Smoke Progress",
      action: "created",
      old_data: null,
      new_data: JSON.stringify({ status: "waiting" }),
      changed_by: userId,
    });

    fixtures = { userId, sessionToken, jobId, jobNumber, itemId, progressId };
  });

  beforeEach(async () => {
    if (!fixtures) throw new Error("INTEGRATION_SMOKE_FIXTURES_UNAVAILABLE");
    (await cookies()).set(SESSION_COOKIE_NAME, fixtures.sessionToken);
  });

  afterAll(async () => {
    const cookieStore = await cookies();
    cookieStore.delete(SESSION_COOKIE_NAME);
    cookieStore.delete(CSRF_COOKIE_NAME);
    await registry?.cleanup();
  });

  it("returns the Registry-owned authenticated session and permissions", async () => {
    const response = await getSession();
    const body = await response.json() as {
      user: { id: string; role: string } | null;
      permissions: unknown[];
    };

    expect(response.status).toBe(200);
    expect(body.user).toMatchObject({
      id: fixtures?.userId,
      role: "admin",
    });
    expect(Array.isArray(body.permissions)).toBe(true);
  });

  it("lists the Registry-owned SO and its Item", async () => {
    const jobNumber = fixtures?.jobNumber;
    if (!jobNumber) throw new Error("INTEGRATION_SMOKE_JOB_UNAVAILABLE");

    const response = await getJobs(new Request(
      `http://localhost/api/jobs?q=${encodeURIComponent(jobNumber)}`,
    ));
    const body = await response.json() as {
      jobs: Array<{ id: string; items: Array<{ id: string }> }>;
      total: number;
    };
    const job = body.jobs.find((entry) => entry.id === fixtures?.jobId);

    expect(response.status).toBe(200);
    expect(body.total).toBeGreaterThan(0);
    expect(job).toBeDefined();
    expect(job?.items.some((item) => item.id === fixtures?.itemId)).toBe(true);
  });

  it("returns the Registry-owned SO details", async () => {
    const jobId = fixtures?.jobId;
    if (!jobId) throw new Error("INTEGRATION_SMOKE_JOB_UNAVAILABLE");

    const response = await getJob(
      new Request(`http://localhost/api/jobs/${jobId}`),
      { params: Promise.resolve({ jobId }) },
    );
    const body = await response.json() as { job: { id: string; jobNumber: string } };

    expect(response.status).toBe(200);
    expect(body.job.id).toBe(jobId);
    expect(body.job.jobNumber).toBe(fixtures?.jobNumber);
  });

  it("returns the Registry-owned Items for the SO", async () => {
    const jobId = fixtures?.jobId;
    if (!jobId) throw new Error("INTEGRATION_SMOKE_JOB_UNAVAILABLE");

    const response = await getItems(
      new Request(`http://localhost/api/jobs/${jobId}/items`),
      { params: Promise.resolve({ jobId }) },
    );
    const body = await response.json() as { items: Array<{ id: string; serialNumber: string }> };
    const item = body.items.find((entry) => entry.id === fixtures?.itemId);

    expect(response.status).toBe(200);
    expect(item?.serialNumber).toBe(`SMOKE-${registry?.runId}`);
  });

  it("returns the Registry-owned Progress and its History", async () => {
    const jobId = fixtures?.jobId;
    const itemId = fixtures?.itemId;
    const progressId = fixtures?.progressId;
    if (!jobId || !itemId || !progressId) throw new Error("INTEGRATION_SMOKE_ITEM_UNAVAILABLE");
    const context = { params: Promise.resolve({ jobId, itemId }) };

    const progressResponse = await getProgress(
      new Request(`http://localhost/api/jobs/${jobId}/items/${itemId}/progress`),
      context,
    );
    const progressBody = await progressResponse.json() as {
      progress: Array<{ id: string; itemId: string; taskName: string }>;
    };
    const progress = progressBody.progress.find((entry) => entry.id === progressId);

    expect(progressResponse.status).toBe(200);
    expect(progress).toMatchObject({
      id: progressId,
      itemId,
      taskName: "Integration Smoke Progress",
    });

    const historyResponse = await getProgressHistory(
      new Request(`http://localhost/api/jobs/${jobId}/items/${itemId}/progress/history`),
      context,
    );
    const historyBody = await historyResponse.json() as {
      history: Array<{ progressId: string; itemId: string; action: string }>;
    };

    expect(historyResponse.status).toBe(200);
    expect(historyBody.history.some((entry) =>
      entry.progressId === progressId &&
      entry.itemId === itemId &&
      entry.action === "created",
    )).toBe(true);
  });

  it("revokes its own session on logout and returns an unauthenticated session", async () => {
    const csrfToken = (await cookies()).get(CSRF_COOKIE_NAME)?.value;
    expect(csrfToken).toBeTruthy();
    if (!csrfToken) throw new Error("INTEGRATION_SMOKE_CSRF_COOKIE_UNAVAILABLE");

    const logoutResponse = await postLogout(new Request("http://localhost/api/auth/logout", {
      method: "POST",
      headers: { "x-csrf-token": csrfToken },
    }));

    expect(logoutResponse.status).toBe(200);
    await expect(logoutResponse.json()).resolves.toMatchObject({ ok: true });

    const sessionResponse = await getSession();
    const sessionBody = await sessionResponse.json() as {
      user: { id: string } | null;
      permissions: unknown[];
    };
    expect(sessionResponse.status).toBe(200);
    expect(sessionBody.user).toBeNull();
    expect(sessionBody.permissions).toEqual([]);
  });
});
