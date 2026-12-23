import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

const uiSource = readFileSync(new URL("../../public/js/tasks/item-progress-ui.js", import.meta.url), "utf8");

const progressRecord = {
  id: "progress-1",
  taskName: "Install OS",
  taskDescription: "Prepare device",
  status: "waiting",
  createdAt: "2026-01-01T00:00:00.000Z",
};

function createHarness({
  role = "head_technician",
  userId = "tech-1",
  assignedUserId = "tech-1",
  assistantUserId = null,
  itemStatus = "waiting",
  permissions = {
    "progress.create": true,
    "progress.update": true,
    "progress.delete": true,
    "progress.restore": true,
    "progress.change_status": true,
    "tasks.change_status": true,
  },
  progress = [progressRecord],
  history = [{ action: "created", taskNameSnapshot: "Install OS" }],
  onItemStatusUpdated = vi.fn(async () => {}),
}: {
  role?: string;
  userId?: string;
  assignedUserId?: string | null;
  assistantUserId?: string | null;
  itemStatus?: string;
  permissions?: Record<string, boolean>;
  progress?: typeof progressRecord[];
  history?: {
    id?: string;
    progressId?: string;
    action: string;
    taskNameSnapshot: string;
    serialNumberSnapshot?: string;
    createdAt?: string;
  }[];
  onItemStatusUpdated?: ReturnType<typeof vi.fn>;
} = {}) {
  const dom = new JSDOM(`
    <div id="taskList">
      <button type="button" data-item-progress="item-1" data-job-id="job-1"
        data-serial-number="SN-001" data-item-status="${itemStatus}"
        data-item-assigned-user-id="${assignedUserId || ''}"
        data-item-assistant-user-id="${assistantUserId || ''}">Progress</button>
    </div>
    <div id="itemProgressDialog" hidden>
      <h2 id="itemProgressTitle"></h2>
      <p id="itemProgressMessage" role="status" aria-live="polite"></p>
      <div id="itemStatusControls"></div>
      <form id="createItemProgressForm" hidden>
        <input name="taskName" maxlength="255" required>
        <textarea name="taskDescription" maxlength="16000"></textarea>
        <button type="submit">เพิ่ม</button>
      </form>
      <ol id="itemProgressList"></ol>
      <ol id="itemProgressHistory"></ol>
      <button id="closeItemProgress" type="button">ปิด</button>
    </div>
  `, { url: "http://localhost/services" });
  const currentUser = { id: userId, role };
  const item = { assignedUserId, assistantUserId };
  const store = {
    getItemProgress: vi.fn(async () => progress),
    getItemProgressHistory: vi.fn(async () => history),
    createItemProgress: vi.fn(async () => ({ progress: { id: "progress-new" } })),
    updateItemProgress: vi.fn(async () => ({ ok: true })),
    deleteItemProgress: vi.fn(async () => ({ ok: true })),
    restoreItemProgress: vi.fn(async () => ({ ok: true })),
    updateItemProgressStatus: vi.fn(async () => ({ ok: true })),
    updateItemStatus: vi.fn(async () => ({ ok: true })),
    canManageItem: vi.fn((_, permission, user) => {
      if (!permissions[permission] || !["head_technician", "technician"].includes(user?.role)) return false;
      if (user.role === "head_technician") return true;
      return [item.assignedUserId, item.assistantUserId].some(id => id === user.id);
    }),
  };
  const confirm = vi.fn(() => true);
  dom.window.confirm = confirm;
  const context = {
    document: dom.window.document,
    window: dom.window,
    HTMLFormElement: dom.window.HTMLFormElement,
    AppAuth: { getCurrentUser: () => currentUser },
    TaskStore: store,
  };
  runInNewContext(uiSource, context);
  dom.window.ItemProgressUI.setup({ onItemStatusUpdated });

  return { dom, store, onItemStatusUpdated, confirm };
}

async function settle() {
  await new Promise(resolve => setTimeout(resolve, 0));
}

function click(dom: JSDOM, selector: string) {
  const element = dom.window.document.querySelector(selector);
  if (!element) throw new Error(`Missing element: ${selector}`);
  element.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  return element;
}

function submit(dom: JSDOM, form: HTMLFormElement) {
  form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
}

function field(form: HTMLFormElement, name: string) {
  const control = form.elements.namedItem(name);
  if (!control) throw new Error(`Missing form control: ${name}`);
  return control as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
}

describe("Item Progress UI", () => {
  it("loads and displays Progress and History in the existing dialog", async () => {
    const { dom, store } = createHarness();
    click(dom, "[data-item-progress]");
    await settle();

    expect(dom.window.document.getElementById("itemProgressDialog")?.hidden).toBe(false);
    expect(dom.window.document.getElementById("itemProgressTitle")?.textContent).toBe("Progress SN-001");
    expect(dom.window.document.getElementById("itemProgressList")?.textContent).toContain("Install OS");
    expect(dom.window.document.getElementById("itemProgressHistory")?.textContent).toContain("created");
    expect(store.getItemProgress).toHaveBeenCalledWith("job-1", "item-1");
    expect(store.getItemProgressHistory).toHaveBeenCalledWith("job-1", "item-1");
  });

  it("creates Progress and reloads the updated list and history", async () => {
    const { dom, store } = createHarness({
      progress: [],
      history: [],
    });
    store.getItemProgress
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ ...progressRecord, taskName: "New Progress" }]);
    store.getItemProgressHistory
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ action: "created", taskNameSnapshot: "New Progress" }]);
    click(dom, "[data-item-progress]");
    await settle();

    const form = dom.window.document.getElementById("createItemProgressForm") as HTMLFormElement;
    field(form, "taskName").value = "New Progress";
    field(form, "taskDescription").value = "New detail";
    submit(dom, form);
    await settle();

    expect(store.createItemProgress).toHaveBeenCalledWith("job-1", "item-1", "New Progress", "New detail");
    expect(store.getItemProgress).toHaveBeenCalledTimes(2);
    expect(dom.window.document.getElementById("itemProgressList")?.textContent).toContain("New Progress");
    expect(dom.window.document.getElementById("itemProgressMessage")?.textContent).toBe("สร้าง Progress สำเร็จ");
  });

  it("edits Progress and reloads the changed record", async () => {
    const { dom, store } = createHarness();
    store.getItemProgress
      .mockResolvedValueOnce([progressRecord])
      .mockResolvedValueOnce([{ ...progressRecord, taskName: "Updated Progress" }]);
    click(dom, "[data-item-progress]");
    await settle();
    click(dom, "[data-edit-progress]");

    const form = dom.window.document.querySelector("[data-edit-progress-form]") as HTMLFormElement;
    field(form, "taskName").value = "Updated Progress";
    field(form, "taskDescription").value = "Updated detail";
    submit(dom, form);
    await settle();

    expect(store.updateItemProgress).toHaveBeenCalledWith(
      "job-1", "item-1", "progress-1", "Updated Progress", "Updated detail",
    );
    expect(store.getItemProgress).toHaveBeenCalledTimes(2);
    expect(dom.window.document.getElementById("itemProgressList")?.textContent).toContain("Updated Progress");
    expect(dom.window.document.getElementById("itemProgressMessage")?.textContent).toBe("แก้ไข Progress สำเร็จ");
  });

  it("changes S/N status for an assigned Technician and refreshes the job list", async () => {
    const onItemStatusUpdated = vi.fn(async () => {});
    const { dom, store } = createHarness({ role: "technician", onItemStatusUpdated });
    click(dom, "[data-item-progress]");
    await settle();
    const form = dom.window.document.querySelector("[data-item-status-form]") as HTMLFormElement;
    field(form, "status").value = "progress";
    submit(dom, form);
    await settle();

    expect(store.updateItemStatus).toHaveBeenCalledWith("job-1", "item-1", "progress", {
      username: "",
      password: "",
    });
    expect(onItemStatusUpdated).toHaveBeenCalledOnce();
    expect(dom.window.document.querySelector(".s-item-current-status")?.textContent).toContain("กำลังดำเนินการ");
  });

  it("changes Progress status only with progress.change_status permission", async () => {
    const { dom, store } = createHarness({
      role: "technician",
      permissions: { "progress.change_status": true, "tasks.change_status": false },
    });
    click(dom, "[data-item-progress]");
    await settle();

    expect(dom.window.document.querySelector("[data-progress-status-form]")).not.toBeNull();
    expect(dom.window.document.querySelector("[data-item-status-form]")).toBeNull();
    const form = dom.window.document.querySelector("[data-progress-status-form]") as HTMLFormElement;
    field(form, "status").value = "done";
    submit(dom, form);
    await settle();

    expect(store.updateItemProgressStatus).toHaveBeenCalledWith(
      "job-1", "item-1", "progress-1", "done",
    );
    expect(store.updateItemStatus).not.toHaveBeenCalled();
  });

  it("confirms Progress deletion and offers Restore for a soft-deleted history entry", async () => {
    const trashedEntry = {
      id: "log-trashed",
      progressId: "progress-1",
      action: "trashed",
      taskNameSnapshot: "Install OS",
      serialNumberSnapshot: "SN-001",
      createdAt: "2026-01-01T01:00:00.000Z",
    };
    const { dom, store, confirm } = createHarness({
      role: "head_technician",
      progress: [progressRecord],
      history: [{ action: "created", taskNameSnapshot: "Install OS" }],
    });
    store.getItemProgress
      .mockResolvedValueOnce([progressRecord])
      .mockResolvedValueOnce([]);
    store.getItemProgressHistory
      .mockResolvedValueOnce([{ action: "created", taskNameSnapshot: "Install OS" }])
      .mockResolvedValueOnce([trashedEntry]);
    click(dom, "[data-item-progress]");
    await settle();
    click(dom, "[data-delete-progress]");
    await settle();

    expect(confirm).toHaveBeenCalledOnce();
    expect(store.deleteItemProgress).toHaveBeenCalledWith("job-1", "item-1", "progress-1");
    expect(dom.window.document.querySelector("[data-progress-row]")).toBeNull();
    expect(dom.window.document.querySelector("[data-restore-progress]")).not.toBeNull();
  });

  it("restores Progress and refreshes the active list", async () => {
    const trashedEntry = {
      id: "log-trashed",
      progressId: "progress-1",
      action: "trashed",
      taskNameSnapshot: "Install OS",
      serialNumberSnapshot: "SN-001",
      createdAt: "2026-01-01T01:00:00.000Z",
    };
    const restoredEntry = { ...trashedEntry, id: "log-restored", action: "restored" };
    const { dom, store } = createHarness({
      role: "head_technician",
      progress: [],
      history: [trashedEntry],
    });
    store.getItemProgress
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([progressRecord]);
    store.getItemProgressHistory
      .mockResolvedValueOnce([trashedEntry])
      .mockResolvedValueOnce([restoredEntry, trashedEntry]);
    click(dom, "[data-item-progress]");
    await settle();

    click(dom, "[data-restore-progress]");
    await settle();

    expect(store.restoreItemProgress).toHaveBeenCalledWith("job-1", "item-1", "progress-1");
    expect(dom.window.document.querySelector("[data-progress-row]")).not.toBeNull();
    expect(dom.window.document.querySelector("[data-restore-progress]")).toBeNull();
    expect(dom.window.document.getElementById("itemProgressMessage")?.textContent)
      .toBe("กู้คืน Progress สำเร็จ");
  });

  it("refreshes Progress after a stale delete response and shows the API error", async () => {
    const { dom, store } = createHarness({ role: "head_technician" });
    store.deleteItemProgress.mockRejectedValue(Object.assign(new Error("Progress เปลี่ยนแปลงแล้ว"), {
      status: 409,
    }));
    click(dom, "[data-item-progress]");
    await settle();
    click(dom, "[data-delete-progress]");
    await settle();

    expect(store.getItemProgress).toHaveBeenCalledTimes(2);
    expect(dom.window.document.getElementById("itemProgressMessage")?.textContent)
      .toBe("Progress เปลี่ยนแปลงแล้ว");
    expect(dom.window.document.getElementById("itemProgressMessage")?.getAttribute("role")).toBe("alert");
  });

  it("requires reauthentication when an assigned Technician marks the S/N done", async () => {
    const { dom, store } = createHarness({ role: "technician", itemStatus: "progress" });
    click(dom, "[data-item-progress]");
    await settle();
    const form = dom.window.document.querySelector("[data-item-status-form]") as HTMLFormElement;
    const status = field(form, "status") as HTMLSelectElement;
    status.value = "done";
    status.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    field(form, "username").value = "tech-user";
    field(form, "password").value = "confirmed-password";
    submit(dom, form);
    await settle();

    expect(store.updateItemStatus).toHaveBeenCalledWith("job-1", "item-1", "done", {
      username: "tech-user",
      password: "confirmed-password",
    });
    expect(dom.window.document.querySelector("[data-item-status-form]")).toBeNull();
  });

  it.each([
    ["intern", "tech-1", "tech-1"],
    ["user", "tech-1", "tech-1"],
    ["technician", "other-tech", null],
  ])("hides Progress and S/N mutation actions for %s / unassigned access", async (role, userId, assignedUserId) => {
    const { dom, store } = createHarness({ role, userId, assignedUserId });
    click(dom, "[data-item-progress]");
    await settle();

    expect(dom.window.document.getElementById("createItemProgressForm")?.hidden).toBe(true);
    expect(dom.window.document.querySelector("[data-edit-progress]")).toBeNull();
    expect(dom.window.document.querySelector("[data-item-status-form]")).toBeNull();
    expect(dom.window.document.querySelector("[data-progress-status-form]")).toBeNull();
    expect(dom.window.document.querySelector("[data-delete-progress]")).toBeNull();
    expect(dom.window.document.querySelector("[data-restore-progress]")).toBeNull();
    expect(store.canManageItem).toHaveBeenCalled();
  });

  it("shows API validation errors and does not reload after a failed save", async () => {
    const { dom, store } = createHarness({ progress: [], history: [] });
    store.createItemProgress.mockRejectedValue(new Error("ชื่อ Progress ไม่ถูกต้อง"));
    click(dom, "[data-item-progress]");
    await settle();
    const form = dom.window.document.getElementById("createItemProgressForm") as HTMLFormElement;
    field(form, "taskName").value = "Install OS";
    submit(dom, form);
    await settle();

    const message = dom.window.document.getElementById("itemProgressMessage");
    expect(store.createItemProgress).toHaveBeenCalledOnce();
    expect(store.getItemProgress).toHaveBeenCalledOnce();
    expect(message?.textContent).toBe("ชื่อ Progress ไม่ถูกต้อง");
    expect(message?.getAttribute("role")).toBe("alert");
  });

  it("prevents submitting an invalid create form", async () => {
    const { dom, store } = createHarness({ progress: [], history: [] });
    click(dom, "[data-item-progress]");
    await settle();
    const form = dom.window.document.getElementById("createItemProgressForm") as HTMLFormElement;
    submit(dom, form);
    await settle();

    expect(store.createItemProgress).not.toHaveBeenCalled();
  });
});
