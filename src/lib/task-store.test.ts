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
