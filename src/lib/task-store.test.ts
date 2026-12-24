import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const taskStoreSource = readFileSync(new URL("../../public/js/tasks/task-store.js", import.meta.url), "utf8");

describe("TaskStore Trash loading", () => {
  it("coalesces overlapping Trash requests", async () => {
    const calls: string[] = [];
    const tasks = vi.fn(async (action: string) => {
      calls.push(action);
      const result = action === "permissions"
        ? { permissions: { "trash.view": true } }
        : { tasks: [{ id: "job-1" }] };
      return { ok: true, json: async () => result };
    });
    const context = { AppApi: { tasks } };
    runInNewContext(taskStoreSource, context);

    const results = await runInNewContext("Promise.all([TaskStore.getTrash(), TaskStore.getTrash()])", context);

    expect(results).toEqual([[{ id: "job-1" }], [{ id: "job-1" }]]);
    expect(calls).toEqual(["permissions", "trash"]);
  });
});

describe("TaskStore SO number suggestion", () => {
  it("requests and validates the server-generated SO number", async () => {
    const calls: string[] = [];
    const tasks = vi.fn(async (action: string) => {
      calls.push(action);
      const result = action === "permissions"
        ? { permissions: { "tasks.create": true } }
        : { jobNumber: "SO69-001" };
      return { ok: true, json: async () => result };
    });
    const context = { AppApi: { tasks } };
    runInNewContext(taskStoreSource, context);

    const number = await runInNewContext("TaskStore.getNextJobNumber()", context);

    expect(number).toBe("SO69-001");
    expect(calls).toEqual(["permissions", "nextNumber"]);
  });
});

describe("TaskStore status payloads", () => {
  it("sends only the SO identifier and status for SO changes", async () => {
    const calls: { action: string; data?: Record<string, unknown> }[] = [];
    const tasks = vi.fn(async (action: string, data?: Record<string, unknown>) => {
      calls.push({ action, data });
      return {
        ok: true,
        json: async () => action === "permissions" ? { permissions: {} } : { ok: true },
      };
    });
    const context = { AppApi: { tasks } };
    runInNewContext(taskStoreSource, context);

    await runInNewContext("TaskStore.updateStatus('job-1', 'done')", context);

    expect(calls).toEqual([
      { action: "permissions", data: {} },
      { action: "updateStatus", data: { id: "job-1", status: "done" } },
    ]);
  });

  it("sends only job, item, and status for S/N changes", async () => {
    const calls: { action: string; data?: Record<string, unknown> }[] = [];
    const tasks = vi.fn(async (action: string, data?: Record<string, unknown>) => {
      calls.push({ action, data });
      return {
        ok: true,
        json: async () => action === "permissions" ? { permissions: {} } : { ok: true },
      };
    });
    const context = { AppApi: { tasks } };
    runInNewContext(taskStoreSource, context);

    await runInNewContext("TaskStore.updateItemStatus('job-1', 'item-1', 'done')", context);

    expect(calls).toEqual([
      { action: "permissions", data: {} },
      { action: "updateItemStatus", data: { jobId: "job-1", itemId: "item-1", status: "done" } },
    ]);
  });
});

describe("TaskStore assignment payloads", () => {
  const task = {
    id: "job-1",
    technicianId: "supervisor-1",
    assistantId: "assistant-1",
    installationAssistantId: "assistant-1",
    detail: "SO detail",
  };

  it("omits assignment fields from single and bulk updates without assignment permission", async () => {
    const calls: { action: string; data?: Record<string, unknown> }[] = [];
    const tasks = vi.fn(async (action: string, data?: Record<string, unknown>) => {
      calls.push({ action, data });
      const result = action === "permissions"
        ? { permissions: { "tasks.assign": false } }
        : action === "bulkUpdate"
          ? { results: [{ id: "job-1", taskId: "SO-001", ok: true }], succeeded: 1, failed: 0, ok: true }
        : { ok: true };
      return { ok: true, json: async () => result };
    });
    const context = { AppApi: { tasks }, task };
    runInNewContext(taskStoreSource, context);

    await runInNewContext("TaskStore.update(task)", context);
    await runInNewContext("TaskStore.bulkUpdate([task])", context);

    expect(calls.map(({ action }) => action)).toEqual(["permissions", "update", "bulkUpdate"]);
    for (const data of [calls[1].data, (calls[2].data?.tasks as Record<string, unknown>[])[0]]) {
      expect(data).not.toHaveProperty("technicianId");
      expect(data).not.toHaveProperty("assistantId");
      expect(data).not.toHaveProperty("installationAssistantId");
      expect(data).toHaveProperty("detail", "SO detail");
    }
  });

  it("returns per-SO results from bulk updates instead of discarding them", async () => {
    const bulkResult = {
      ok: false,
      succeeded: 1,
      failed: 1,
      results: [
        { id: "job-1", taskId: "SO-001", ok: true },
        { id: "job-2", taskId: "SO-002", ok: false, error: "Rejected" },
      ],
    };
    const tasks = vi.fn(async (action: string) => {
      const result = action === "permissions"
        ? { permissions: { "tasks.assign": true } }
        : bulkResult;
      return { ok: true, json: async () => result };
    });
    const context = {
      AppApi: { tasks },
      task: [
        { id: "job-1", taskId: "SO-001" },
        { id: "job-2", taskId: "SO-002" },
      ],
    };
    runInNewContext(taskStoreSource, context);

    const result = await runInNewContext("TaskStore.bulkUpdate(task)", context);

    expect(result).toEqual(bulkResult);
  });

  it("saves per-S/N assignments through the existing task action", async () => {
    const calls: { action: string; data?: Record<string, unknown> }[] = [];
    const items = [{
      id: "item-1",
      itemName: "Laptop",
      serialNumber: "SN-001",
      department: "IT",
      assignedUserId: "main-user",
      assistantUserId: "intern-user",
    }];
    const tasks = vi.fn(async (action: string, data?: Record<string, unknown>) => {
      calls.push({ action, data });
      const result = action === "permissions" ? { permissions: { "tasks.assign": true } } : { ok: true };
      return { ok: true, json: async () => result };
    });
    const context = { AppApi: { tasks }, jobId: "job-1", items };
    runInNewContext(taskStoreSource, context);

    await runInNewContext("TaskStore.updateItemAssignments(jobId, items)", context);

    expect(calls.map(({ action }) => action)).toEqual(["permissions", "updateItemAssignments"]);
    expect(calls[1].data).toEqual({ jobId: "job-1", items });
  });

  it("preserves assignment fields when assignment permission is granted", async () => {
    const calls: { action: string; data?: Record<string, unknown> }[] = [];
    const tasks = vi.fn(async (action: string, data?: Record<string, unknown>) => {
      calls.push({ action, data });
      const result = action === "permissions"
        ? { permissions: { "tasks.assign": true } }
        : { ok: true };
      return { ok: true, json: async () => result };
    });
    const context = { AppApi: { tasks }, task };
    runInNewContext(taskStoreSource, context);

    await runInNewContext("TaskStore.update(task)", context);

    expect(calls[1].data).toHaveProperty("technicianId", "supervisor-1");
    expect(calls[1].data).toHaveProperty("assistantId", "assistant-1");
  });
});

describe("TaskStore Progress write access", () => {
  const assignedItem = {
    assignedUserId: "tech-main",
    assistantUserId: "tech-assistant",
  };
  const progressPermissions = {
    "progress.create": true,
    "progress.update": true,
    "progress.delete": true,
    "progress.restore": true,
    "progress.change_status": true,
    "tasks.change_status": true,
  };

  it("allows Head Technicians with the server permission regardless of item assignment", async () => {
    const tasks = vi.fn(async () => ({
      ok: true,
      json: async () => ({ permissions: progressPermissions }),
    }));
    const context = { AppApi: { tasks } };
    runInNewContext(taskStoreSource, context);
    await runInNewContext("TaskStore.getPermissions()", context);

    expect(runInNewContext(
      "TaskStore.canManageItem({ assignedUserId: 'other-user' }, 'progress.create', { id: 'head-id', role: 'head_technician' })",
      context,
    )).toBe(true);
  });

  it("allows assigned main and assistant Technicians but denies unassigned Technicians", async () => {
    const tasks = vi.fn(async () => ({
      ok: true,
      json: async () => ({ permissions: progressPermissions }),
    }));
    const context = { AppApi: { tasks }, assignedItem };
    runInNewContext(taskStoreSource, context);
    await runInNewContext("TaskStore.getPermissions()", context);

    expect(runInNewContext(
      "TaskStore.canManageItem(assignedItem, 'tasks.change_status', { id: 'tech-main', role: 'technician' })",
      context,
    )).toBe(true);
    expect(runInNewContext(
      "TaskStore.canManageItem(assignedItem, 'progress.update', { id: 'tech-assistant', role: 'technician' })",
      context,
    )).toBe(true);
    expect(runInNewContext(
      "TaskStore.canManageItem(assignedItem, 'progress.delete', { id: 'tech-main', role: 'technician' })",
      context,
    )).toBe(true);
    expect(runInNewContext(
      "TaskStore.canManageItem(assignedItem, 'progress.restore', { id: 'tech-main', role: 'technician' })",
      context,
    )).toBe(true);
    expect(runInNewContext(
      "TaskStore.canManageItem(assignedItem, 'progress.change_status', { id: 'tech-main', role: 'technician' })",
      context,
    )).toBe(true);
    expect(runInNewContext(
      "TaskStore.canManageItem(assignedItem, 'progress.create', { id: 'other-user', role: 'technician' })",
      context,
    )).toBe(false);
  });

  it("does not treat S/N status permission as Progress status permission", async () => {
    const tasks = vi.fn(async () => ({
      ok: true,
      json: async () => ({ permissions: { "tasks.change_status": true } }),
    }));
    const context = { AppApi: { tasks }, assignedItem };
    runInNewContext(taskStoreSource, context);
    await runInNewContext("TaskStore.getPermissions()", context);

    expect(runInNewContext(
      "TaskStore.canManageItem(assignedItem, 'progress.change_status', { id: 'tech-main', role: 'technician' })",
      context,
    )).toBe(false);
    expect(runInNewContext(
      "TaskStore.canManageItem(assignedItem, 'tasks.change_status', { id: 'tech-main', role: 'technician' })",
      context,
    )).toBe(true);
  });

  it("routes Progress mutations through distinct TaskStore actions", async () => {
    const calls: { action: string; data?: Record<string, unknown> }[] = [];
    const tasks = vi.fn(async (action: string, data?: Record<string, unknown>) => {
      calls.push({ action, data });
      return {
        ok: true,
        json: async () => action === "permissions"
          ? { permissions: progressPermissions }
          : { ok: true },
      };
    });
    const context = { AppApi: { tasks } };
    runInNewContext(taskStoreSource, context);

    await runInNewContext(
      "Promise.all([TaskStore.deleteItemProgress('job-1', 'item-1', 'progress-1'), TaskStore.restoreItemProgress('job-1', 'item-1', 'progress-1'), TaskStore.updateItemProgressStatus('job-1', 'item-1', 'progress-1', 'done')])",
      context,
    );

    expect(calls.map(({ action }) => action)).toEqual([
      "permissions",
      "deleteItemProgress",
      "restoreItemProgress",
      "updateItemProgressStatus",
    ]);
    expect(calls.slice(1).map(({ data }) => data)).toEqual([
      { jobId: "job-1", itemId: "item-1", progressId: "progress-1" },
      { jobId: "job-1", itemId: "item-1", progressId: "progress-1" },
      { jobId: "job-1", itemId: "item-1", progressId: "progress-1", status: "done" },
    ]);
  });

  it.each(["admin", "store", "intern", "user"])("hides mutation actions for %s", async (role) => {
    const tasks = vi.fn(async () => ({
      ok: true,
      json: async () => ({ permissions: progressPermissions }),
    }));
    const context = { AppApi: { tasks }, assignedItem, role };
    runInNewContext(taskStoreSource, context);
    await runInNewContext("TaskStore.getPermissions()", context);

    expect(runInNewContext(
      "TaskStore.canManageItem(assignedItem, 'progress.create', { id: 'tech-main', role })",
      context,
    )).toBe(false);
  });

  it("surfaces API validation messages returned in the error field", async () => {
    const tasks = vi.fn(async (action: string) => ({
      ok: action === "permissions",
      json: async () => action === "permissions"
        ? { permissions: progressPermissions }
        : { error: "ชื่อ Progress ไม่ถูกต้อง" },
    }));
    const context = { AppApi: { tasks } };
    runInNewContext(taskStoreSource, context);

    const errorMessage = await runInNewContext(
      "TaskStore.createItemProgress('job-1', 'item-1', '', '').catch(error => error.message)",
      context,
    );

    expect(errorMessage).toBe("ชื่อ Progress ไม่ถูกต้อง");
  });
});
