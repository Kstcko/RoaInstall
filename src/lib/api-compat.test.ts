import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const adapterSource = readFileSync(new URL("../../public/js/api-compat.js", import.meta.url), "utf8");

type Api = {
  users: (action: string, data?: Record<string, unknown>) => Promise<Response>;
  tasks: (action: string, data?: Record<string, unknown>) => Promise<Response>;
  installReports: (action: string, data?: Record<string, unknown>) => Promise<Response>;
  siteUpdates: (action: string, data?: Record<string, unknown>) => Promise<Response>;
};

function createAdapter(responseBody: unknown = { ok: true }, responseStatuses: number[] = []) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const responseBodies = Array.isArray(responseBody) ? responseBody : [responseBody];
  let responseIndex = 0;
  const originalFetch = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const index = responseIndex++;
    const body = responseBodies[Math.min(index, responseBodies.length - 1)];
    return new Response(JSON.stringify(body), {
      status: responseStatuses[Math.min(index, responseStatuses.length - 1)] ?? 200,
      headers: { "Content-Type": "application/json" },
    });

    it("saves per-S/N assignments through the existing item update API", async () => {
      const adapter = createAdapter();
      const items = [{
        id: "item-1",
        itemName: "Laptop",
        serialNumber: "SN-001",
        department: "IT",
        assignedUserId: "main-user",
        assistantUserId: "intern-user",
      }];

      await adapter.api.tasks("updateItemAssignments", { jobId: "job-1", items });

      expect(adapter.calls).toHaveLength(1);
      expect(adapter.calls[0].url).toBe("/api/jobs/job-1/items");
      expect(adapter.calls[0].init?.method).toBe("PUT");
      expect(JSON.parse(String(adapter.calls[0].init?.body))).toEqual({ items });
    });
  });
  const context: {
    window: { fetch: typeof originalFetch; AppApi?: Api };
    document: { cookie: string; querySelector: () => null };
    Headers: typeof Headers;
    Response: typeof Response;
    console: { warn: ReturnType<typeof vi.fn> };
    Date: DateConstructor;
    Set: SetConstructor;
    Map: MapConstructor;
    Promise: PromiseConstructor;
    JSON: JSON;
    Object: ObjectConstructor;
    Error: ErrorConstructor;
  } = {
    window: { fetch: originalFetch },
    document: { cookie: "csrf_token=test-token", querySelector: () => null },
    Headers,
    Response,
    console: { warn: vi.fn() },
    Date,
    Set,
    Map,
    Promise,
    JSON,
    Object,
    Error,
  };
  runInNewContext(adapterSource, context);
  if (!context.window.AppApi) throw new Error("Next API client was not initialized");
  return { api: context.window.AppApi, calls, originalFetch };
}

function makeTrashJobs(start: number, count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `job-${start + index}`,
    jobNumber: `ROA-${start + index}`,
    jobName: `Job ${start + index}`,
    items: [],
    deletedAt: "2026-01-01T00:00:00.000Z",
    permanentDeleteAllowed: false,
  }));
}

function makeTrashPage(page: number, total: number, jobs: unknown[]) {
  return {
    jobs,
    page,
    pageSize: 50,
    total,
    totalPages: Math.max(1, Math.ceil(total / 50)),
  };
}

function makeJobs(start: number, count: number): Record<string, unknown>[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `job-${start + index}`,
    jobNumber: `SO-${start + index}`,
    jobName: `Job ${start + index}`,
    items: [],
  }));
}

function makeJobPage(page: number, total: number, jobs: unknown[]) {
  return {
    jobs,
    page,
    pageSize: 50,
    total,
    totalPages: Math.max(1, Math.ceil(total / 50)),
  };
}

describe("legacy API compatibility adapter", () => {
  it("maps staff creation to the Next.js account contract", async () => {
    const adapter = createAdapter();
    const response = await adapter.api.users("createEmployee", {
      username: "staff01",
      displayName: "Staff One",
      email: "staff@example.test",
      role: "store",
      password: "a-secure-password",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, message: "สร้างบัญชีพนักงานเรียบร้อยแล้ว" });
    expect(adapter.calls).toHaveLength(1);
    expect(adapter.calls[0].url).toBe("/api/staff/users");
    expect(adapter.calls[0].init?.method).toBe("POST");
    expect(JSON.parse(String(adapter.calls[0].init?.body))).toEqual({
      username: "staff01",
      displayName: "Staff One",
      email: "staff@example.test",
      role: "store",
      password: "a-secure-password",
    });
  });

  it("reactivates a deactivated staff account through the supported PATCH contract", async () => {
    const adapter = createAdapter();
    const response = await adapter.api.users("reactivateEmployee", { userId: "user-1" });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      message: "เปิดใช้งานบัญชีพนักงานเรียบร้อยแล้ว",
    });
    expect(adapter.calls).toHaveLength(1);
    expect(adapter.calls[0].url).toBe("/api/staff/users/user-1");
    expect(adapter.calls[0].init?.method).toBe("PATCH");
    expect(JSON.parse(String(adapter.calls[0].init?.body))).toEqual({ active: true });
  });

  it("sends a complete permission matrix using the supported PATCH contract", async () => {
    const adapter = createAdapter();
    await adapter.api.users("updateRolePermissions", {
      role: "head_technician",
      permissions: { "jobs.view": true, "jobs.assign_supervisor": true, "users.manage": false },
    });
    expect(adapter.calls[0].url).toBe("/api/staff/permissions");
    expect(adapter.calls[0].init?.method).toBe("PATCH");
    expect(JSON.parse(String(adapter.calls[0].init?.body))).toEqual({
      roleCode: "head_technician",
      permissions: ["jobs.view", "jobs.assign_supervisor"],
    });
  });

  it.each([false, true])("preserves rememberMe=$rememberMe in the login request", async (rememberMe) => {
    const adapter = createAdapter({ ok: false });
    await adapter.api.users("login", {
      email: "user@example.test",
      password: "correct-password",
      remember: rememberMe,
    });

    expect(adapter.calls).toHaveLength(1);
    expect(adapter.calls[0].url).toBe("/api/auth/login");
    expect(adapter.calls[0].init?.method).toBe("POST");
    expect(JSON.parse(String(adapter.calls[0].init?.body))).toEqual({
      email: "user@example.test",
      password: "correct-password",
      remember: rememberMe,
    });
  });

  it("opens an Install Report form session for the selected item", async () => {
    const adapter = createAdapter({ ok: true });
    await adapter.api.installReports("open", {
      itemId: "item-id",
      formUrl: "https://forms.example.test/install",
    });

    expect(adapter.calls).toHaveLength(1);
    expect(adapter.calls[0].url).toBe("/api/reports/install");
    expect(adapter.calls[0].init?.method).toBe("POST");
    expect(JSON.parse(String(adapter.calls[0].init?.body))).toEqual({
      itemId: "item-id",
      formUrl: "https://forms.example.test/install",
    });
  });

  it("updates the profile name using the database display-name field", async () => {
    const adapter = createAdapter([
      { ok: true },
      { user: { id: "user-1", email: "example@example.test", displayName: "Example User" } },
    ]);
    const response = await adapter.api.users("updateProfile", {
      displayName: "Example User",
      email: "example@example.test",
      phone: "0800000000",
      currentPassword: "current-password",
    });

    expect(adapter.calls).toHaveLength(2);
    expect(await response.json()).toMatchObject({ user: { displayName: "Example User" } });
    expect(adapter.calls[0].url).toBe("/api/profile");
    expect(adapter.calls[0].init?.method).toBe("PUT");
    expect(JSON.parse(String(adapter.calls[0].init?.body))).toEqual({
      displayName: "Example User",
      email: "example@example.test",
      phone: "0800000000",
      currentPassword: "current-password",
    });
    expect(adapter.calls[1].url).toBe("/api/auth/session");
  });

  it("sends password changes to the authenticated profile API", async () => {
    const adapter = createAdapter({ ok: true, passwordChanged: true });
    const response = await adapter.api.users("changePassword", {
      currentPassword: "current-password",
      newPassword: "new-password-long",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, passwordChanged: true });
    expect(adapter.calls).toHaveLength(1);
    expect(adapter.calls[0].url).toBe("/api/profile");
    expect(adapter.calls[0].init?.method).toBe("PUT");
    expect(JSON.parse(String(adapter.calls[0].init?.body))).toEqual({
      currentPassword: "current-password",
      newPassword: "new-password-long",
    });
  });

  it("does not fall back to a PHP endpoint for an unsupported action", async () => {
    const adapter = createAdapter();
    const response = await adapter.api.users("unsupportedLegacyAction");

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "ไม่รองรับคำสั่งนี้ใน Next.js API" });
    expect(adapter.originalFetch).not.toHaveBeenCalled();
  });

  it("loads job status history from the Next.js API", async () => {
    const adapter = createAdapter({ history: [] });
    const response = await adapter.api.tasks("statusHistory", { id: "job-id" });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ history: [] });
    expect(adapter.calls).toHaveLength(1);
    expect(adapter.calls[0].url).toBe("/api/jobs/job-id/status");
    expect(adapter.calls[0].init?.method).toBe("GET");
  });

  it("loads Progress and its history through the existing read routes", async () => {
    const adapter = createAdapter([
      { progress: [{ id: "progress-1", taskName: "Install OS" }] },
      { history: [{ action: "created" }] },
    ]);
    const progressResponse = await adapter.api.tasks("itemProgress", { jobId: "job/id", itemId: "item/id" });
    const historyResponse = await adapter.api.tasks("itemProgressHistory", { jobId: "job/id", itemId: "item/id" });

    expect(await progressResponse.json()).toEqual({ progress: [{ id: "progress-1", taskName: "Install OS" }] });
    expect(await historyResponse.json()).toEqual({ history: [{ action: "created" }] });
    expect(adapter.calls.map(({ url, init }) => [url, init?.method])).toEqual([
      ["/api/jobs/job%2Fid/items/item%2Fid/progress", "GET"],
      ["/api/jobs/job%2Fid/items/item%2Fid/progress/history", "GET"],
    ]);
  });

  it("maps create and edit Progress payloads to their existing routes", async () => {
    const adapter = createAdapter([{ progress: { id: "progress-1" } }, { ok: true }], [201, 200]);
    const created = await adapter.api.tasks("createItemProgress", {
      jobId: "job-1",
      itemId: "item-1",
      taskName: "Install OS",
      taskDescription: "Prepare device",
    });
    const updated = await adapter.api.tasks("updateItemProgress", {
      jobId: "job-1",
      itemId: "item-1",
      progressId: "progress-1",
      taskName: "Install OS 2",
      taskDescription: "",
    });

    expect(created.status).toBe(200);
    expect(updated.status).toBe(200);
    expect(adapter.calls.map(({ url, init }) => [url, init?.method, JSON.parse(String(init?.body))])).toEqual([
      ["/api/jobs/job-1/items/item-1/progress", "POST", {
        task_name: "Install OS",
        task_description: "Prepare device",
      }],
      ["/api/jobs/job-1/items/item-1/progress/progress-1", "PATCH", {
        task_name: "Install OS 2",
        task_description: "",
      }],
    ]);
  });

  it("maps Progress delete, restore, and status changes to their existing routes", async () => {
    const adapter = createAdapter([{ ok: true }, { ok: true }, { ok: true }]);

    await adapter.api.tasks("deleteItemProgress", {
      jobId: "job-1",
      itemId: "item-1",
      progressId: "progress-1",
    });
    await adapter.api.tasks("restoreItemProgress", {
      jobId: "job-1",
      itemId: "item-1",
      progressId: "progress-1",
    });
    await adapter.api.tasks("updateItemProgressStatus", {
      jobId: "job-1",
      itemId: "item-1",
      progressId: "progress-1",
      status: "done",
    });

    expect(adapter.calls.map(({ url, init }) => [
      url,
      init?.method,
      init?.body ? JSON.parse(String(init.body)) : undefined,
    ])).toEqual([
      ["/api/jobs/job-1/items/item-1/progress/progress-1", "DELETE", undefined],
      ["/api/jobs/job-1/items/item-1/progress/progress-1/restore", "PATCH", {}],
      ["/api/jobs/job-1/items/item-1/progress/progress-1/status", "PATCH", { status: "done" }],
    ]);
  });

  it("maps S/N status changes without forwarding credentials", async () => {
    const adapter = createAdapter([{ ok: true }, { ok: true }]);
    await adapter.api.tasks("updateItemStatus", {
      jobId: "job-1",
      itemId: "item-1",
      status: "progress",
    });
    await adapter.api.tasks("updateItemStatus", {
      jobId: "job-1",
      itemId: "item-1",
      status: "done",
      username: "tech-user",
      password: "test-password",
    });

    expect(adapter.calls.map(({ url, init }) => [url, init?.method, JSON.parse(String(init?.body))])).toEqual([
      ["/api/jobs/job-1/items/item-1/status", "PATCH", { status: "progress" }],
      ["/api/jobs/job-1/items/item-1/status", "PATCH", { status: "done" }],
    ]);
  });

  it("does not map a direct SO status update action", async () => {
    const adapter = createAdapter();

    const response = await adapter.api.tasks("updateStatus", { id: "job-1", status: "done" });

    expect(response.status).toBe(503);
    expect(adapter.calls).toHaveLength(0);
  });

  it.each(["head_technician", "technician"])(
    "maps S/N status permission for %s without exposing a manual SO status permission",
    async role => {
      const adapter = createAdapter({
        user: { id: "user-1", role },
        permissions: ["jobs.change_status"],
      });

      const response = await adapter.api.tasks("permissions");
      const result = await response.json();

      expect(result.permissions["tasks.change_status"]).toBe(true);
      expect(result.permissions).not.toHaveProperty("tasks.change_job_status");
    },
  );

  it("maps Progress and S/N status permissions for the UI", async () => {
    const adapter = createAdapter({
      user: { id: "tech-1", role: "technician" },
      permissions: [
        "progress.view",
        "progress.create",
        "progress.update",
        "progress.delete",
        "progress.restore",
        "progress.change_status",
        "jobs.change_status",
      ],
    });

    const response = await adapter.api.tasks("permissions");
    const { permissions } = await response.json();

    expect(permissions).toMatchObject({
      "progress.view": true,
      "progress.create": true,
      "progress.update": true,
      "progress.delete": true,
      "progress.restore": true,
      "progress.change_status": true,
      "tasks.change_status": true,
    });
  });

  it("preserves read-only Progress visibility for Intern sessions", async () => {
    const adapter = createAdapter({
      user: { id: "intern-1", role: "intern" },
      permissions: ["jobs.view", "progress.view"],
    });

    const response = await adapter.api.tasks("permissions");
    const result = await response.json();

    expect(result.permissions["progress.view"]).toBe(true);
    expect(result.permissions["tasks.edit"]).toBe(false);
    expect(result.permissions["tasks.assign"]).toBe(false);
  });

  it.each([
    ["head_technician", true],
    ["technician", true],
    ["admin", false],
    ["store", false],
    ["intern", false],
    ["user", false],
  ])("exposes assignment control for eligible roles only when permission is granted (%s)", async (role, expected) => {
    const adapter = createAdapter({
      user: { id: "user-1", role },
      permissions: ["jobs.assign_supervisor"],
    });

    const response = await adapter.api.tasks("permissions");
    const result = await response.json();

    expect(result.permissions["tasks.assign"]).toBe(expected);
  });

  it("does not expose assignment controls when an eligible role lacks the assignment permission", async () => {
    const adapter = createAdapter({
      user: { id: "user-1", role: "technician" },
      permissions: ["jobs.view"],
    });

    const response = await adapter.api.tasks("permissions");
    const result = await response.json();

    expect(result.permissions["tasks.assign"]).toBe(false);
  });

  it("hides assignment controls from Admin", async () => {
    const adapter = createAdapter({
      user: { id: "admin-1", role: "admin" },
      permissions: ["jobs.view"],
    });

    const response = await adapter.api.tasks("permissions");
    const result = await response.json();

    expect(result.permissions["tasks.assign"]).toBe(false);
  });

  it.each([
    ["head_technician", ["jobs.assign_supervisor"], true, false, false],
    ["technician", ["jobs.assign_supervisor", "jobs.view", "jobs.change_status"], true, false, false],
    ["admin", ["jobs.update", "jobs.delete"], false, true, true],
    ["store", ["jobs.update", "jobs.delete"], false, true, true],
    ["intern", ["jobs.view"], false, false, false],
    ["user", ["jobs.view"], false, false, false],
  ])("maps assignment and deletion actions for %s", async (role, permissions, canAssign, canEdit, canDelete) => {
    const adapter = createAdapter({
      user: { id: "user-1", role },
      permissions,
    });

    const response = await adapter.api.tasks("permissions");
    const result = await response.json();

    expect(result.permissions["tasks.assign"]).toBe(canAssign);
    expect(result.permissions["tasks.edit"]).toBe(canEdit);
    expect(result.permissions["tasks.delete"]).toBe(canDelete);
  });

  it("loads eligible Report items separately from the visibility-scoped Report list", async () => {
    const adapter = createAdapter([
      { eligibleItems: [{ itemId: "item-1", serialNumber: "SN-001" }] },
      { reports: [{ id: "report-1" }] },
    ]);

    const eligibleResponse = await adapter.api.installReports("eligible");
    const reportListResponse = await adapter.api.installReports("list");

    expect(await eligibleResponse.json()).toMatchObject({
      items: [{ id: "item-1", serialNumber: "SN-001" }],
    });
    expect(await reportListResponse.json()).toEqual({ reports: [{ id: "report-1" }] });
    expect(adapter.calls.map(({ url, init }) => [url, init?.method])).toEqual([
      ["/api/reports/install/eligible", "GET"],
      ["/api/reports/install", "GET"],
    ]);
  });

  it("creates an SO without sending an incomplete S/N item when the serial field is empty", async () => {
    const adapter = createAdapter({ id: "job-id" });

    const response = await adapter.api.tasks("create", {
      taskId: "JOB-001",
      customerName: "Example Customer",
      detail: "Computer installation",
      date: "2026-01-01",
      dueAt: "2026-01-02",
      assetIdentifiers: [],
      technicianId: "supervisor-id",
      assistantId: "assistant-id",
    });

    expect(response.status).toBe(200);
    const payload = JSON.parse(String(adapter.calls[0].init?.body));
    expect(payload).toMatchObject({
      jobNumber: "JOB-001",
      customerName: "Example Customer",
      createdDate: "2026-01-01",
      deliveryDate: "2026-01-02",
      items: [],
    });
    expect(payload).not.toHaveProperty("supervisorId");
    expect(payload).not.toHaveProperty("assistantId");
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["empty", ""],
  ])("uses the created date as the outgoing delivery date when it is %s", async (_label, dueAt) => {
    const adapter = createAdapter({ id: "job-id" });

    await adapter.api.tasks("create", {
      date: "2026-01-01",
      dueAt,
      assetIdentifiers: [],
    });

    expect(JSON.parse(String(adapter.calls[0].init?.body)).deliveryDate).toBe("2026-01-01");
  });

  it("uses the current server sequence when the displayed SO number remains automatic", async () => {
    const adapter = createAdapter({ id: "job-id" });
    await adapter.api.tasks("create", {
      taskId: "SO69-001",
      autoGeneratedJobNumber: true,
      customerName: "Example Customer",
      detail: "Computer installation",
      date: "2026-01-01",
      dueAt: "2026-01-02",
      assetIdentifiers: [],
    });

    expect(JSON.parse(String(adapter.calls[0].init?.body))).toMatchObject({
      jobNumber: null,
      customerName: "Example Customer",
    });
  });

  it("saves Customer Name without sending a change to an already-created SO number", async () => {
    const adapter = createAdapter({ ok: true });
    await adapter.api.tasks("update", {
      id: "job-id",
      taskId: "SO69-001",
      customerName: "Example Customer",
      detail: "Computer installation",
      date: "2026-01-01",
      dueAt: "2026-01-02",
      assetIdentifiers: [],
    });

    expect(adapter.calls[0].url).toBe("/api/jobs/job-id");
    const patch = JSON.parse(String(adapter.calls[0].init?.body));
    expect(patch.customerName).toBe("Example Customer");
    expect(patch).not.toHaveProperty("jobNumber");
    expect(patch).not.toHaveProperty("taskId");
  });

  it("loads the current suggested SO number through the existing jobs API", async () => {
    const adapter = createAdapter({ jobNumber: "SO69-001" });
    const response = await adapter.api.tasks("nextNumber");

    expect(await response.json()).toEqual({ jobNumber: "SO69-001" });
    expect(adapter.calls.map(({ url, init }) => [url, init?.method])).toEqual([
      ["/api/jobs?nextNumber=1", "GET"],
    ]);
  });

  it("creates an SO and unassigned S/N without sending technician assignments", async () => {
    const adapter = createAdapter({ id: "job-id" });

    await adapter.api.tasks("create", {
      taskId: "JOB-001",
      detail: "Computer installation",
      date: "2026-01-01",
      dueAt: "2026-01-02",
      assetIdentifiers: ["SN-001"],
    });

    const payload = JSON.parse(String(adapter.calls[0].init?.body));
    expect(payload).not.toHaveProperty("supervisorId");
    expect(payload).not.toHaveProperty("assistantId");
    expect(payload.items).toMatchObject([{
      serialNumber: "SN-001",
      assignedUserId: null,
      assistantUserId: null,
    }]);
  });

  it("preserves both primary and assistant S/N assignments in the API payload", async () => {
    const adapter = createAdapter({ id: "job-id" });

    await adapter.api.tasks("create", {
      taskId: "JOB-001",
      detail: "Computer installation",
      date: "2026-01-01",
      dueAt: "2026-01-02",
      assetIdentifiers: ["SN-001"],
      items: [{
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        serialNumber: "SN-001",
        assignedUserId: "main-user",
        assistantUserId: "assistant-user",
      }],
    });

    const payload = JSON.parse(String(adapter.calls[0].init?.body));
    expect(payload.items[0]).toMatchObject({
      serialNumber: "SN-001",
      assignedUserId: "main-user",
      assistantUserId: "assistant-user",
    });
  });

  it("allows repeated Serial Numbers and preserves each existing item ID during edit", async () => {
    const adapter = createAdapter();
    await adapter.api.tasks("update", {
      id: "job-1",
      taskId: "JOB-001",
      date: "2026-01-01",
      dueAt: "2026-01-02",
      assetIdentifiers: ["SN-001", "sn-001"],
      items: [
        { id: "item-1", itemName: "Device A", serialNumber: "SN-001", assignedUserId: "main-1" },
        { id: "item-2", itemName: "Device B", serialNumber: "SN-001", assignedUserId: "main-2" },
      ],
    });

    const payload = JSON.parse(String(adapter.calls[0].init?.body));
    expect(payload.items.map((item: { id?: string }) => item.id)).toEqual(["item-1", "item-2"]);
    expect(payload.items.map((item: { serialNumber: string }) => item.serialNumber)).toEqual(["SN-001", "sn-001"]);
  });

  it("rejects Serial Numbers over 100 characters before making an API request", async () => {
    const adapter = createAdapter();

    const response = await adapter.api.tasks("create", {
      taskId: "JOB-001",
      date: "2026-01-01",
      dueAt: "2026-01-02",
      assetIdentifiers: ["S".repeat(101)],
    });

    expect(response.status).toBe(400);
    expect(adapter.originalFetch).not.toHaveBeenCalled();
  });

  it.each([5, 50])("loads all Trash items for a total of %i from one page", async (total) => {
    const adapter = createAdapter([makeTrashPage(1, total, makeTrashJobs(1, total))]);

    const response = await adapter.api.tasks("trash");
    const result = await response.json();

    expect(response.status).toBe(200);
    expect(result.tasks).toHaveLength(total);
    expect(adapter.calls.map((call) => call.url)).toEqual(["/api/jobs?trash=1&page=1"]);
  });

  it("loads every SO page and preserves job and item fields", async () => {
    const firstPageJobs = makeJobs(1, 50);
    firstPageJobs[0] = {
      ...firstPageJobs[0],
      createdById: "creator-1",
      creator: "Requester",
      supervisorId: "supervisor-1",
      supervisor: "Supervisor",
      assistant: "Assistant",
      customerName: "Example Customer",
      status: "progress",
      createdDate: "2026-01-01",
      deliveryDate: "2026-01-05",
      items: [
        { id: "item-1", serialNumber: "SN-001", status: "progress", department: "IT" },
        { id: "item-2", serialNumber: "SN-002", status: "done", department: "IT" },
      ],
    };
    const adapter = createAdapter([
      { user: { role: "head_technician" }, permissions: ["jobs.view"] },
      makeJobPage(1, 51, firstPageJobs),
      makeJobPage(2, 51, makeJobs(51, 1)),
    ]);

    const response = await adapter.api.tasks("list");
    const result = await response.json();

    expect(response.status).toBe(200);
    expect(result.tasks).toHaveLength(51);
    expect(result.tasks[0]).toMatchObject({
      taskId: "SO-1",
      customerName: "Example Customer",
      createdById: "creator-1",
      department: "Requester",
      technicianId: "supervisor-1",
      technician: "Supervisor",
      installationAssistant: "Assistant",
      itemDepartment: "IT",
      assetIdentifier: "SN-001, SN-002",
      items: [
        { id: "item-1", status: "progress" },
        { id: "item-2", status: "done" },
      ],
    });
    expect(adapter.calls.map(({ url }) => url)).toEqual([
      "/api/auth/session",
      "/api/jobs?page=1",
      "/api/jobs?page=2",
    ]);
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["empty", ""],
  ])("uses the created date when the API delivery date is %s", async (_label, deliveryDate) => {
    const job = {
      ...makeJobs(1, 1)[0],
      createdDate: "2026-01-01",
      deliveryDate,
    };
    const adapter = createAdapter([
      { user: { role: "head_technician" }, permissions: ["jobs.view"] },
      makeJobPage(1, 1, [job]),
    ]);

    const response = await adapter.api.tasks("list");
    const result = await response.json();

    expect(response.status).toBe(200);
    expect(result.tasks[0]).toMatchObject({ date: "2026-01-01", dueAt: "2026-01-01" });
  });

  it.each([
    ["valid waiting", "waiting"],
    ["null", null],
    ["undefined", undefined],
    ["empty string", ""],
    ["whitespace", " \t "],
    ["unknown status", "unknown"],
  ])("preserves %s SO status from the API response", async (_label, status) => {
    const job = { ...makeJobs(1, 1)[0], status };
    const adapter = createAdapter([
      { user: { role: "head_technician" }, permissions: ["jobs.view"] },
      makeJobPage(1, 1, [job]),
    ]);

    const response = await adapter.api.tasks("list");
    const result = await response.json();

    expect(response.status).toBe(200);
    expect(result.tasks[0].status).toBe(status);
  });

  it("rejects incomplete active SO pages instead of returning partial data", async () => {
    const adapter = createAdapter([
      { user: { role: "head_technician" }, permissions: ["jobs.view"] },
      makeJobPage(1, 51, makeJobs(1, 50)),
      makeJobPage(2, 51, []),
    ]);

    const response = await adapter.api.tasks("list");

    expect(response.status).toBe(503);
    expect((await response.json()).message).toContain("เปลี่ยนแปลง");
    expect(adapter.calls).toHaveLength(3);
  });

  it("rejects duplicate SOs across active list pages", async () => {
    const adapter = createAdapter([
      { user: { role: "head_technician" }, permissions: ["jobs.view"] },
      makeJobPage(1, 51, makeJobs(1, 50)),
      makeJobPage(2, 51, makeJobs(50, 1)),
    ]);

    const response = await adapter.api.tasks("list");

    expect(response.status).toBe(503);
    expect((await response.json()).message).toContain("ซ้ำ");
  });

  it("handles an empty active SO list", async () => {
    const adapter = createAdapter([
      { user: { role: "head_technician" }, permissions: ["jobs.view"] },
      makeJobPage(1, 0, []),
    ]);

    const response = await adapter.api.tasks("list");

    expect(response.status).toBe(200);
    expect((await response.json()).tasks).toEqual([]);
    expect(adapter.calls.map(({ url }) => url)).toEqual(["/api/auth/session", "/api/jobs?page=1"]);
  });

  it("rejects clearing the required SO supervisor before making a request", async () => {
    const adapter = createAdapter();

    const response = await adapter.api.tasks("update", {
      id: "job-1",
      technicianId: "",
      assetIdentifiers: ["SN-001"],
    });

    expect(response.status).toBe(400);
    expect((await response.json()).message).toContain("ต้องมีหัวหน้าช่าง");
    expect(adapter.originalFetch).not.toHaveBeenCalled();
  });

  it("reports all SO updates as successful when every request succeeds", async () => {
    const adapter = createAdapter([{ ok: true }, { ok: true }]);
    const response = await adapter.api.tasks("bulkUpdate", {
      tasks: [
        { id: "job-1", taskId: "SO-001", assetIdentifiers: [] },
        { id: "job-2", taskId: "SO-002", assetIdentifiers: [] },
      ],
    });

    expect(await response.json()).toEqual({
      ok: true,
      succeeded: 2,
      failed: 0,
      results: [
        { id: "job-1", taskId: "SO-001", ok: true },
        { id: "job-2", taskId: "SO-002", ok: true },
      ],
    });
    expect(adapter.calls.map(({ url }) => url)).toEqual(["/api/jobs/job-1", "/api/jobs/job-2"]);
  });

  it("continues after every SO update fails and reports each error", async () => {
    const adapter = createAdapter(
      [{ message: "Invalid first SO" }, { message: "Invalid second SO" }],
      [400, 409],
    );
    const response = await adapter.api.tasks("bulkUpdate", {
      tasks: [
        { id: "job-1", taskId: "SO-001", assetIdentifiers: [] },
        { id: "job-2", taskId: "SO-002", assetIdentifiers: [] },
      ],
    });
    const result = await response.json();

    expect(result).toMatchObject({
      ok: false,
      succeeded: 0,
      failed: 2,
      results: [
        { taskId: "SO-001", ok: false, error: "Invalid first SO" },
        { taskId: "SO-002", ok: false, error: "Invalid second SO" },
      ],
    });
    expect(adapter.calls).toHaveLength(2);
  });

  it("continues to later SOs when the first update fails", async () => {
    const adapter = createAdapter([{ message: "Rejected" }, { ok: true }], [400, 200]);
    const response = await adapter.api.tasks("bulkUpdate", {
      tasks: [
        { id: "job-1", taskId: "SO-001", assetIdentifiers: [] },
        { id: "job-2", taskId: "SO-002", assetIdentifiers: [] },
      ],
    });
    const result = await response.json();

    expect(result).toMatchObject({ ok: false, succeeded: 1, failed: 1 });
    expect(result.results.map((item: { ok: boolean }) => item.ok)).toEqual([false, true]);
    expect(adapter.calls.map(({ url }) => url)).toEqual(["/api/jobs/job-1", "/api/jobs/job-2"]);
  });

  it("continues after a middle SO failure and preserves input order", async () => {
    const adapter = createAdapter([{ ok: true }, { message: "Rejected" }, { ok: true }], [200, 409, 200]);
    const response = await adapter.api.tasks("bulkUpdate", {
      tasks: [
        { id: "job-1", taskId: "SO-001", assetIdentifiers: [] },
        { id: "job-2", taskId: "SO-002", assetIdentifiers: [] },
        { id: "job-3", taskId: "SO-003", assetIdentifiers: [] },
      ],
    });
    const result = await response.json();

    expect(result).toMatchObject({ ok: false, succeeded: 2, failed: 1 });
    expect(result.results.map((item: { taskId: string }) => item.taskId))
      .toEqual(["SO-001", "SO-002", "SO-003"]);
    expect(result.results.map((item: { ok: boolean }) => item.ok)).toEqual([true, false, true]);
    expect(result.results[1]).toMatchObject({ taskId: "SO-002", error: "Rejected" });
    expect(adapter.calls).toHaveLength(3);
  });

  it("reports partial outcomes without an overall success result", async () => {
    const adapter = createAdapter([{ ok: true }, { message: "Rejected" }, { message: "Unavailable" }], [200, 400, 503]);
    const response = await adapter.api.tasks("bulkUpdate", {
      tasks: [
        { id: "job-1", taskId: "SO-001", assetIdentifiers: [] },
        { id: "job-2", taskId: "SO-002", assetIdentifiers: [] },
        { id: "job-3", taskId: "SO-003", assetIdentifiers: [] },
      ],
    });
    const result = await response.json();

    expect(result.ok).toBe(false);
    expect(result.succeeded + result.failed).toBe(3);
    expect(result.results.filter((item: { ok: boolean }) => item.ok)).toHaveLength(result.succeeded);
    expect(result.results.filter((item: { ok: boolean }) => !item.ok)).toHaveLength(result.failed);
    expect(result.results.filter((item: { ok: boolean }) => !item.ok).map((item: { taskId: string }) => item.taskId))
      .toEqual(["SO-002", "SO-003"]);
  });

  it("sends an explicit assistant clear and preserves multiple serial numbers", async () => {
    const adapter = createAdapter({ ok: true });
    const response = await adapter.api.tasks("update", {
      id: "job-1",
      technicianId: "supervisor-1",
      assistantId: "",
      detail: "Computer installation",
      date: "2026-01-01",
      dueAt: "2026-01-05",
      assetIdentifiers: ["SN-001", "SN-002"],
      items: [
        { id: "item-1", serialNumber: "SN-001", department: "IT" },
        { id: "item-2", serialNumber: "SN-002", department: "IT" },
      ],
    });

    expect(response.status).toBe(200);
    expect(JSON.parse(String(adapter.calls[0].init?.body))).toMatchObject({
      supervisorId: "supervisor-1",
      assistantId: null,
      items: [
        { id: "item-1", serialNumber: "SN-001" },
        { id: "item-2", serialNumber: "SN-002" },
      ],
    });
  });

  it("matches existing S/N items by Serial Number when the order is unchanged", async () => {
    const adapter = createAdapter({ ok: true });
    await adapter.api.tasks("update", {
      id: "job-1",
      technicianId: "supervisor-1",
      assetIdentifiers: ["SN-001", "SN-002"],
      items: [
        { id: "item-1", serialNumber: "SN-001", department: "IT" },
        { id: "item-2", serialNumber: "SN-002", department: "HR" },
      ],
    });

    const items = JSON.parse(String(adapter.calls[0].init?.body)).items;
    expect(items.map((item: { id?: string }) => item.id)).toEqual(["item-1", "item-2"]);
  });

  it("matches existing S/N items by Serial Number after reorder", async () => {
    const adapter = createAdapter({ ok: true });
    await adapter.api.tasks("update", {
      id: "job-1",
      technicianId: "supervisor-1",
      assetIdentifiers: ["SN-002", "SN-001"],
      items: [
        { id: "item-1", serialNumber: "SN-001", department: "IT" },
        { id: "item-2", serialNumber: "SN-002", department: "HR" },
      ],
    });

    const items = JSON.parse(String(adapter.calls[0].init?.body)).items;
    expect(items).toMatchObject([
      { id: "item-2", serialNumber: "SN-002" },
      { id: "item-1", serialNumber: "SN-001" },
    ]);
  });

  it("does not assign an old item ID to a newly added S/N", async () => {
    const adapter = createAdapter({ ok: true });
    await adapter.api.tasks("update", {
      id: "job-1",
      technicianId: "supervisor-1",
      assetIdentifiers: ["SN-001", "SN-NEW"],
      items: [
        { id: "item-1", serialNumber: "SN-001", department: "IT" },
        { id: "item-2", serialNumber: "SN-OLD", department: "HR" },
      ],
    });

    const items = JSON.parse(String(adapter.calls[0].init?.body)).items;
    expect(items).toMatchObject([
      { id: "item-1", serialNumber: "SN-001" },
      { serialNumber: "SN-NEW" },
    ]);
    expect(items[1]).not.toHaveProperty("id");
  });

  it("does not reuse old IDs after removing an S/N and adding a replacement", async () => {
    const adapter = createAdapter({ ok: true });
    await adapter.api.tasks("update", {
      id: "job-1",
      technicianId: "supervisor-1",
      assetIdentifiers: ["SN-REPLACEMENT"],
      items: [
        { id: "item-removed", serialNumber: "SN-REMOVED", department: "IT" },
      ],
    });

    const items = JSON.parse(String(adapter.calls[0].init?.body)).items;
    expect(items).toEqual([{
      itemName: "รายการงาน",
      serialNumber: "SN-REPLACEMENT",
      department: null,
      assignedUserId: null,
      assistantUserId: null,
    }]);
  });

  it("does not match an S/N to an old item at the same array index", async () => {
    const adapter = createAdapter({ ok: true });
    await adapter.api.tasks("update", {
      id: "job-1",
      technicianId: "supervisor-1",
      assetIdentifiers: ["SN-DIFFERENT"],
      items: [
        { id: "item-1", serialNumber: "SN-001", department: "IT" },
      ],
    });

    const items = JSON.parse(String(adapter.calls[0].init?.body)).items;
    expect(items[0]).not.toHaveProperty("id");
  });

  it("prevents duplicate item IDs in reordered and added S/N payloads", async () => {
    const adapter = createAdapter({ ok: true });
    await adapter.api.tasks("update", {
      id: "job-1",
      technicianId: "supervisor-1",
      assetIdentifiers: ["SN-002", "SN-NEW", "SN-001"],
      items: [
        { id: "item-1", serialNumber: "SN-001", department: "IT" },
        { id: "item-2", serialNumber: "SN-002", department: "HR" },
      ],
    });

    const items = JSON.parse(String(adapter.calls[0].init?.body)).items;
    const itemIds = items.map((item: { id?: string }) => item.id).filter(Boolean);
    expect(new Set(itemIds).size).toBe(itemIds.length);
    expect(items.find((item: { serialNumber: string }) => item.serialNumber === "SN-NEW"))
      .not.toHaveProperty("id");
  });

  it("does not clear an assistant when its legacy name has no usable account ID", async () => {
    const adapter = createAdapter({ ok: true });

    const response = await adapter.api.tasks("update", {
      id: "job-1",
      technicianId: "supervisor-1",
      installationAssistant: "Legacy assistant",
      detail: "Computer installation",
      date: "2026-01-01",
      dueAt: "2026-01-05",
      assetIdentifiers: [],
    });

    expect(response.status).toBe(200);
    expect(JSON.parse(String(adapter.calls[0].init?.body))).not.toHaveProperty("assistantId");
  });

  it.each([103, 125])("loads all %i Trash items in API order without duplicates", async (total) => {
    const pageCount = Math.ceil(total / 50);
    const pages = Array.from({ length: pageCount }, (_, index) => {
      const start = index * 50 + 1;
      const count = Math.min(50, total - index * 50);
      return makeTrashPage(index + 1, total, makeTrashJobs(start, count));
    });
    const adapter = createAdapter(pages);

    const response = await adapter.api.tasks("trash");
    const result = await response.json();
    const ids = result.tasks.map((task: { id: string }) => task.id);

    expect(response.status).toBe(200);
    expect(ids).toEqual(Array.from({ length: total }, (_, index) => `job-${index + 1}`));
    expect(new Set(ids).size).toBe(total);
    expect(adapter.calls.map((call) => call.url)).toEqual(
      Array.from({ length: pageCount }, (_, index) => `/api/jobs?trash=1&page=${index + 1}`),
    );
  });

  it("handles an empty first Trash page without requesting later pages", async () => {
    const adapter = createAdapter([makeTrashPage(1, 0, [])]);

    const response = await adapter.api.tasks("trash");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ tasks: [] });
    expect(adapter.calls).toHaveLength(1);
  });

  it("returns an error rather than partial Trash data when a later page fails", async () => {
    const adapter = createAdapter([
      makeTrashPage(1, 103, makeTrashJobs(1, 50)),
      { error: "page unavailable" },
    ], [200, 503]);

    const response = await adapter.api.tasks("trash");

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ message: "page unavailable" });
    expect(adapter.calls).toHaveLength(2);
  });

  it("rejects duplicated jobs across Trash pages", async () => {
    const firstPage = makeTrashJobs(1, 50);
    const secondPage = makeTrashJobs(50, 1);
    const adapter = createAdapter([
      makeTrashPage(1, 51, firstPage),
      makeTrashPage(2, 51, secondPage),
    ]);

    const response = await adapter.api.tasks("trash");

    expect(response.ok).toBe(false);
    expect((await response.json()).message).toContain("ซ้ำ");
  });

  it("keeps Trash restore and permanent-delete methods mapped to their API routes", async () => {
    const adapter = createAdapter();

    await adapter.api.tasks("restore", { id: "job-1" });
    await adapter.api.tasks("permanentDelete", { id: "job-2" });

    expect(adapter.calls.map(({ url, init }) => [url, init?.method])).toEqual([
      ["/api/jobs/job-1/trash", "PATCH"],
      ["/api/jobs/job-2/trash", "DELETE"],
    ]);
  });

  it("normalizes site-update content and safely defaults missing content", async () => {
    const adapter = createAdapter({
      updates: [
        { id: "content-update", content: "Announcement content" },
        { id: "legacy-update", summary: "Legacy summary" },
        { id: "empty-update", content: "" },
        { id: "missing-update" },
      ],
      unreadCount: 2,
    });

    const response = await adapter.api.siteUpdates("list");
    const result = await response.json();

    expect(result.updates.map((update: { summary: string; changes: unknown[] }) => ({
      summary: update.summary,
      changes: update.changes,
    }))).toEqual([
      { summary: "Announcement content", changes: [] },
      { summary: "Legacy summary", changes: [] },
      { summary: "", changes: [] },
      { summary: "", changes: [] },
    ]);
    expect(result.unreadCount).toBe(2);
  });

  it("keeps site-update read actions mapped to their existing API routes", async () => {
    const adapter = createAdapter({ ok: true });

    await adapter.api.siteUpdates("markRead", { updateId: "update-1" });
    await adapter.api.siteUpdates("markAllRead");

    expect(adapter.calls.map(({ url, init }) => [url, init?.method])).toEqual([
      ["/api/site-updates/update-1/read", "POST"],
      ["/api/site-updates/read-all", "POST"],
    ]);
  });
});
