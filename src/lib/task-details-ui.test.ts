import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

const detailsSource = readFileSync(new URL("../../public/js/tasks/task-details-ui.js", import.meta.url), "utf8");
const task = {
  id: "job-1",
  taskId: "SO-001",
  customerName: "Example Customer",
  department: "Requester",
  date: "2026-01-01",
  dueAt: "2026-01-10",
  technician: "Assigned Head",
  technicianId: "assigned-head",
  installationAssistant: "Assistant",
  status: "progress",
  detail: "Install required software",
  items: [{
    id: "item-1",
    serialNumber: "SN-001",
    itemName: "Laptop",
    department: "IT",
    status: "waiting",
    assignedUserId: "someone-else" as string | null,
    assistantUserId: null as string | null,
    assignedUser: null as string | null,
    assistant: null as string | null,
  }],
};

function createHarness({
  role = "user",
  userId = "current-user",
  permissions = { "jobs.view": true, "progress.view": true },
  records = [task],
  onItemStatusUpdated,
}: {
  role?: string;
  userId?: string;
  permissions?: Record<string, boolean>;
  records?: typeof task[];
  onItemStatusUpdated?: () => Promise<void>;
} = {}) {
  const dom = new JSDOM(`
    <div id="taskList"></div>
    <div id="taskDetailsDialog" class="s-status-dialog" hidden>
      <h2 id="taskDetailsTitle"></h2>
      <p id="taskDetailsMessage"></p>
      <div id="taskDetailsContent"></div>
      <button id="closeTaskDetails" type="button">ปิด</button>
    </div>
    <div class="s-status-dialog" id="itemProgressDialog" hidden></div>
  `, { url: "http://localhost/services" });
  const mutationCalls = {
    update: vi.fn(),
    assign: vi.fn(),
    changeStatus: vi.fn(),
    remove: vi.fn(),
    updateItemStatus: vi.fn(async (_jobId, _itemId, status) => ({ status })),
  };
  const store = {
    hasPermission: vi.fn(permission => permissions[permission] === true),
    canManageItem: vi.fn((item, permission, user) => {
      if (permissions[permission] !== true || !["head_technician", "technician"].includes(user?.role)) return false;
      if (user.role === "head_technician") return true;
      return [item.assignedUserId, item.assistantUserId].some(id => id === user.id);
    }),
    ...mutationCalls,
  };
  const context = {
    window: dom.window,
    document: dom.window.document,
    TaskStore: store,
    AppAuth: { getCurrentUser: () => ({ id: userId, role }) },
  };
  runInNewContext(detailsSource, context);
  const taskDetailsUI = (dom.window as unknown as {
    TaskDetailsUI: {
      renderAction: (item: typeof task) => string;
      canOpenReportForm: (
        record: typeof task,
        serialItem: typeof task.items[number],
        user: { id?: string; userId?: string; role: string },
      ) => boolean;
      renderDetails: (
        item: typeof task,
        renderItemActions?: (
          record: typeof task,
          item: typeof task.items[number],
        ) => { main?: string; assistant?: string } | null,
        canOpenReportForm?: (
          record: typeof task,
          item: typeof task.items[number],
        ) => boolean,
      ) => string;
      renderSoReportAction: (
        item: typeof task,
        canOpenReportForm?: (record: typeof task, serialItem: typeof task.items[number]) => boolean,
      ) => string;
      reportFormUrl: string;
      setup: (options: {
        getTask: (id: string) => typeof task | undefined;
        onItemStatusUpdated?: () => Promise<void>;
        canOpenReportForm?: (
          record: typeof task,
          item: typeof task.items[number],
        ) => boolean;
      }) => void;
    };
  }).TaskDetailsUI;
  taskDetailsUI.setup({
    getTask: id => records.find(record => String(record.id) === String(id)),
    canOpenReportForm: (record, item) =>
      taskDetailsUI.canOpenReportForm(record, item, { id: userId, role }),
    onItemStatusUpdated,
  });
  return { dom, store, mutationCalls, role, taskDetailsUI };
}

function click(dom: JSDOM, selector: string) {
  const element = dom.window.document.querySelector(selector);
  if (!element) throw new Error(`Missing element: ${selector}`);
  element.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  return element;
}

describe("Read-only SO details UI", () => {
  it.each(["admin", "store", "head_technician", "technician", "intern", "user"])(
    "renders the SO details action for %s when jobs.view is granted",
    role => {
      const { dom, taskDetailsUI } = createHarness({ role, permissions: { "jobs.view": true } });
      const action = taskDetailsUI.renderAction(task);
      expect(action).toContain('data-view-task="job-1"');
      expect(action).toContain("SO-001");
      dom.window.document.getElementById("taskList")!.innerHTML = action;
      click(dom, "[data-view-task]");
      expect(dom.window.document.getElementById("taskDetailsDialog")?.hidden).toBe(false);
    },
  );

  it("does not render a details action without jobs.view", () => {
    const { taskDetailsUI } = createHarness({ permissions: { "jobs.view": false } });
    expect(taskDetailsUI.renderAction(task)).toBe("");
  });

  it.each(["user", "intern"])("%s can read SO and S/N details without mutation actions", role => {
    const { dom, mutationCalls, taskDetailsUI } = createHarness({ role });
    dom.window.document.getElementById("taskList")!.innerHTML = taskDetailsUI.renderAction(task);
    click(dom, "[data-view-task]");

    const content = dom.window.document.getElementById("taskDetailsContent")!;
    expect(content.textContent).toContain("SO-001");
    expect(content.textContent).toContain("Example Customer");
    expect(content.textContent).toContain("Install required software");
    expect(content.textContent).toContain("SN-001");
    expect(content.textContent).toContain("รอดำเนินการ");
    expect(content.querySelector("a[href*='edit=']")).toBeNull();
    expect(content.querySelector("form, input, select, [data-assign], [data-delete], [data-status-id]")).toBeNull();
    expect(content.querySelector("[data-item-progress]")).not.toBeNull();
    expect(mutationCalls.update).not.toHaveBeenCalled();
    expect(mutationCalls.assign).not.toHaveBeenCalled();
    expect(mutationCalls.changeStatus).not.toHaveBeenCalled();
    expect(mutationCalls.remove).not.toHaveBeenCalled();
  });

  it("keeps the existing edit workflow available only with tasks.edit", () => {
    const { dom, taskDetailsUI } = createHarness({
      permissions: { "jobs.view": true, "tasks.edit": true },
    });
    dom.window.document.getElementById("taskList")!.innerHTML = taskDetailsUI.renderAction(task);
    click(dom, "[data-view-task]");

    expect(dom.window.document.querySelector("#taskDetailsContent a[href='/install/new?edit=job-1']"))
      .not.toBeNull();
  });

  it("shows Progress entry points only with progress.view", () => {
    const { dom, taskDetailsUI } = createHarness({
      permissions: { "jobs.view": true, "progress.view": false },
    });
    dom.window.document.getElementById("taskList")!.innerHTML = taskDetailsUI.renderAction(task);
    click(dom, "[data-view-task]");

    expect(dom.window.document.querySelector("[data-item-progress]")).toBeNull();
    expect(dom.window.document.getElementById("taskDetailsContent")?.textContent).toContain("SN-001");
  });

  it("renders one seven-column row per S/N and restricts the Forms action to eligible S/Ns", () => {
    const { dom, taskDetailsUI } = createHarness();
    const multiItemTask = {
      ...task,
      status: "done",
      items: [
        {
          ...task.items[0],
          status: "done",
          assignedUserId: "current-user",
          assignedUser: "Main Tech",
          assistant: "Assistant Tech",
        },
        {
          ...task.items[0],
          id: "item-2",
          serialNumber: "SN-002",
          itemName: "Desktop",
          status: "done",
          assignedUserId: null,
          assistantUserId: null,
          assignedUser: null,
          assistant: null,
        },
      ],
    };
    dom.window.document.getElementById("taskDetailsContent")!.innerHTML =
      taskDetailsUI.renderDetails(
        multiItemTask,
        undefined,
        (_record, item) => item.status === "done" && item.assignedUserId === "current-user",
      );
    const table = dom.window.document.querySelector(".s-task-details-table")!;
    const headers = [...table.querySelectorAll("thead th")];
    const rows = [...table.querySelectorAll("tbody tr")];

    expect(headers.map(header => header.textContent?.trim())).toEqual([
      "เลขที่งาน",
      "ซีเรียล",
      "ช่างผู้รับผิดชอบ (Main Technician)",
      "ช่างช่วยเหลือ (Assistant)",
      "สถานะ",
      "Report",
      "Progress",
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelectorAll("td")).toHaveLength(7);
    expect(rows[0].children[0].textContent).toBe("SO-001");
    expect(rows[0].children[1].textContent).toContain("SN-001");
    expect(rows[0].children[2].textContent).toContain("Main Tech");
    expect(rows[0].children[3].textContent).toContain("Assistant Tech");
    expect(rows[1].children[2].textContent).toContain("ยังไม่มอบหมาย");
    expect(rows[1].children[3].textContent).toContain("ยังไม่มอบหมาย");
    expect(rows[1].children[4].textContent).toContain("เสร็จแล้ว");
    expect(rows[0].children[5].querySelector("a")?.textContent).toBe("Report");
    expect(rows[1].children[5].querySelector("a")).toBeNull();
    expect(rows[1].children[5].textContent).toContain("-");
    expect(rows[0].children[5].querySelector("a")?.getAttribute("href"))
      .toBe("https://forms.office.com/Pages/ResponsePage.aspx?id=2uUTEl7hvEuifzF4LivwD51sBwGMfQNOgirdMyiL2txUQ1FYSDBOSFA4VzY1SlU4TTM3TUhWQVZUTC4u&origin=QRCode");
    expect(rows[0].children[5].querySelector("a")?.getAttribute("target")).toBe("_blank");
    expect(rows[0].children[5].querySelector("a")?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(rows[0].children[6].querySelector("[data-item-progress]")?.getAttribute("data-serial-number"))
      .toBe("SN-001");
    expect(rows[1].children[6].querySelector("[data-item-progress]")?.getAttribute("data-serial-number"))
      .toBe("SN-002");
  });

  it.each(["waiting", "progress", "done"])(
    "shows the S/N Report independent of SO status (%s) only to eligible users",
    (soStatus) => {
    const { dom, taskDetailsUI } = createHarness();
    const taskWithStatus = {
      ...task,
      status: soStatus,
      items: [{ ...task.items[0], status: "done", assignedUserId: "current-user" }],
    };
    const reportEligibility = (record: typeof task, item: typeof task.items[number]) =>
      taskDetailsUI.canOpenReportForm(record, item, { id: "current-user", role: "technician" });

    dom.window.document.getElementById("taskDetailsContent")!.innerHTML =
      taskDetailsUI.renderDetails(taskWithStatus, undefined, reportEligibility);
    const report = dom.window.document.querySelector<HTMLAnchorElement>(
      ".s-task-details-report-cell .s-report-link",
    );
    expect(report?.textContent).toBe("Report");
    expect(report?.href).toBe(taskDetailsUI.reportFormUrl);
    expect(dom.window.document.querySelector(
      ".s-task-details-item-actions a[href='/report?itemId=item-1']",
    )).not.toBeNull();

    const unauthorized = (_record: typeof task, item: typeof task.items[number]) =>
      taskDetailsUI.canOpenReportForm(_record, item, { id: "other-user", role: "technician" });
    dom.window.document.getElementById("taskDetailsContent")!.innerHTML =
      taskDetailsUI.renderDetails(taskWithStatus, undefined, unauthorized);
    expect(dom.window.document.querySelector(
      ".s-task-details-item-actions a[href='/report?itemId=item-1']",
    )).toBeNull();
    expect(dom.window.document.querySelector(".s-task-details-report-cell .s-report-link")).toBeNull();
    expect(dom.window.document.querySelector(".s-task-details-report-cell")?.textContent).toContain("-");
    },
  );

  it.each(["waiting", "progress"])(
    "hides the S/N Report until that item is done even when the SO is %s",
    (soStatus) => {
      const { dom, taskDetailsUI } = createHarness();
      const unfinishedTask = {
        ...task,
        status: soStatus,
        items: [{ ...task.items[0], status: "progress", assignedUserId: "current-user" }],
      };
      const reportEligibility = (record: typeof task, item: typeof task.items[number]) =>
        taskDetailsUI.canOpenReportForm(record, item, { id: "current-user", role: "technician" });

      dom.window.document.getElementById("taskDetailsContent")!.innerHTML =
        taskDetailsUI.renderDetails(unfinishedTask, undefined, reportEligibility);
      expect(dom.window.document.querySelector(".s-task-details-report-cell .s-report-link")).toBeNull();
    },
  );

  it("hides the Forms Report when the user lacks jobs.view even if assigned", () => {
    const { dom, taskDetailsUI } = createHarness({
      role: "technician",
      permissions: { "jobs.view": false },
    });
    const completedTask = {
      ...task,
      items: [{ ...task.items[0], status: "done", assignedUserId: "current-user" }],
    };
    const reportEligibility = (record: typeof task, item: typeof task.items[number]) =>
      taskDetailsUI.canOpenReportForm(record, item, { id: "current-user", role: "technician" });

    dom.window.document.getElementById("taskDetailsContent")!.innerHTML =
      taskDetailsUI.renderDetails(completedTask, undefined, reportEligibility);
    expect(dom.window.document.querySelector(".s-task-details-report-cell .s-report-link")).toBeNull();
    expect(dom.window.document.querySelector(
      ".s-task-details-item-actions a[href='/report?itemId=item-1']",
    )).toBeNull();
  });

  it("does not render the external Forms action without an eligibility check", () => {
    const { taskDetailsUI } = createHarness();
    const completedTask = {
      ...task,
      status: "done",
      items: [{ ...task.items[0], status: "done" }],
    };

    expect(taskDetailsUI.renderDetails(completedTask)).not.toContain("forms.office.com");
  });

  it("does not show an SO-level Report in Task Details", () => {
    const { dom, taskDetailsUI } = createHarness();
    const completedTask = {
      ...task,
      status: "done",
      items: [{ ...task.items[0], status: "done", assignedUserId: "current-user" }],
    };
    const reportEligibility = (_record: typeof task, item: typeof task.items[number]) =>
      taskDetailsUI.canOpenReportForm(_record, item, { id: "current-user", role: "technician" });

    dom.window.document.getElementById("taskDetailsContent")!.innerHTML =
      taskDetailsUI.renderDetails(completedTask, undefined, reportEligibility);
    expect(dom.window.document.querySelector(".s-task-details-status-value .s-report-link")).toBeNull();
    expect(dom.window.document.querySelector(".s-task-details-report-cell .s-report-link")?.textContent)
      .toBe("Report");
  });

  it("adds the existing Report page for each completed S/N", () => {
    const { taskDetailsUI } = createHarness();
    const taskDetails = taskDetailsUI.renderDetails(task);
    expect(taskDetails).toContain('data-job-history="job-1"');
    expect(taskDetails.indexOf("s-task-history-panel")).toBeLessThan(taskDetails.indexOf("s-task-details-grid"));
    const completedTask = {
      ...task,
      status: "done",
      items: [{ ...task.items[0], status: "done", assignedUserId: "current-user" }],
    };
    const reportEligibility = (_record: typeof task, item: typeof task.items[number]) =>
      taskDetailsUI.canOpenReportForm(_record, item, { id: "current-user", role: "technician" });
    const details = taskDetailsUI.renderDetails(completedTask, undefined, reportEligibility);
    expect(details).toContain('href="/report?itemId=item-1"');
  });

  it("renders per-S/N assignment controls only when supplied by an authorized caller", () => {
    const { taskDetailsUI } = createHarness({
      permissions: { "jobs.view": true, "progress.view": true, "tasks.assign": true },
    });
    const controls = (_task: typeof task, item: typeof task.items[number]) => ({
      main: `<select data-item-main-assignee="${item.id}"><option value="">รอมอบหมาย</option></select>`,
      assistant: `<select data-item-assistant-assignee="${item.id}"><option value="">รอมอบหมาย</option></select>`,
    });

    expect(taskDetailsUI.renderDetails(task)).not.toContain("data-item-main-assignee");
    expect(taskDetailsUI.renderDetails(task, controls))
      .toContain('data-item-main-assignee="item-1"');
    expect(taskDetailsUI.renderDetails(task, controls))
      .toContain('data-item-assistant-assignee="item-1"');
  });

  it("shows a forward-only status dropdown for an assigned Technician without an Assistant", () => {
    const assignedTask = {
      ...task,
      items: [{
        ...task.items[0],
        assignedUserId: "current-user",
        assistantUserId: null,
        status: "waiting",
      }],
    };
    const { dom, taskDetailsUI } = createHarness({
      role: "technician",
      permissions: { "jobs.view": true, "tasks.change_status": true },
      records: [assignedTask],
    });
    dom.window.document.getElementById("taskDetailsContent")!.innerHTML =
      taskDetailsUI.renderDetails(assignedTask);
    const status = dom.window.document.querySelector("[data-item-status-id]") as HTMLSelectElement;

    expect(status).not.toBeNull();
    expect([...status.options].map(option => option.value)).toEqual(["waiting", "progress"]);
    expect(status.getAttribute("aria-label")).toContain("SN-001");
  });

  it("requires a Main Technician before showing the S/N status dropdown", () => {
    const unassignedTask = {
      ...task,
      items: [{ ...task.items[0], assignedUserId: null, assistantUserId: "current-user" }],
    };
    const { dom, taskDetailsUI } = createHarness({
      role: "technician",
      permissions: { "jobs.view": true, "tasks.change_status": true },
      records: [unassignedTask],
    });

    dom.window.document.getElementById("taskDetailsContent")!.innerHTML =
      taskDetailsUI.renderDetails(unassignedTask);

    expect(dom.window.document.querySelector("[data-item-status-id]")).toBeNull();
    expect(dom.window.document.querySelector(".s-task-details-status-feedback")?.textContent)
      .toContain("กรุณากำหนด Main Technician");
  });

  it.each([
    ["user", "current-user"],
    ["technician", "another-user"],
  ])("keeps status read-only for %s without row permission", (role, userId) => {
    const { dom, taskDetailsUI } = createHarness({
      role,
      userId,
      permissions: { "jobs.view": true, "tasks.change_status": true },
    });
    dom.window.document.getElementById("taskDetailsContent")!.innerHTML =
      taskDetailsUI.renderDetails(task);

    expect(dom.window.document.querySelector("[data-item-status-id]")).toBeNull();
    expect(dom.window.document.querySelector(".s-task-details-table .s-job-status")?.textContent)
      .toContain("รอดำเนินการ");
  });

  it("updates the item status through the existing API and prevents duplicate changes while saving", async () => {
    let finishUpdate: ((result: { status: string }) => void) | undefined;
    const statusTask = {
      ...task,
      items: [{ ...task.items[0], assistantUserId: null, status: "waiting" }],
    };
    const { dom, store, taskDetailsUI } = createHarness({
      role: "head_technician",
      permissions: { "jobs.view": true, "tasks.change_status": true },
      records: [statusTask],
    });
    store.updateItemStatus.mockImplementation(() => new Promise(resolve => { finishUpdate = resolve; }));
    dom.window.document.getElementById("taskDetailsContent")!.innerHTML =
      taskDetailsUI.renderDetails(statusTask);
    const select = dom.window.document.querySelector("[data-item-status-id]") as HTMLSelectElement;
    select.value = "progress";
    select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));

    expect(select.disabled).toBe(true);
    expect(select.nextElementSibling?.textContent).toBe("กำลังบันทึก...");
    select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    expect(store.updateItemStatus).toHaveBeenCalledOnce();
    expect(store.updateItemStatus).toHaveBeenCalledWith("job-1", "item-1", "progress");

    finishUpdate?.({ status: "progress" });
    await new Promise(resolve => setTimeout(resolve, 0));
    const updatedStatus = dom.window.document.querySelector("[data-item-status-id]") as HTMLSelectElement;
    expect(updatedStatus.value).toBe("progress");
  });

  it("rolls back the dropdown and announces API errors", async () => {
    const statusTask = {
      ...task,
      items: [{ ...task.items[0], assistantUserId: null, status: "waiting" }],
    };
    const { dom, store, taskDetailsUI } = createHarness({
      role: "head_technician",
      permissions: { "jobs.view": true, "tasks.change_status": true },
      records: [statusTask],
    });
    store.updateItemStatus.mockRejectedValue(new Error("ไม่มีสิทธิ์เปลี่ยนสถานะรายการ"));
    dom.window.document.getElementById("taskDetailsContent")!.innerHTML =
      taskDetailsUI.renderDetails(statusTask);
    const select = dom.window.document.querySelector("[data-item-status-id]") as HTMLSelectElement;
    select.value = "progress";
    select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(select.value).toBe("waiting");
    expect(select.nextElementSibling?.textContent).toBe("ไม่มีสิทธิ์เปลี่ยนสถานะรายการ");
    expect(select.nextElementSibling?.getAttribute("role")).toBe("alert");
  });

  it("changes S/N to Done directly without opening a confirmation modal", async () => {
    const inProgressTask = {
      ...task,
      items: [{
        ...task.items[0],
        status: "progress",
        assignedUserId: "current-user",
        assistantUserId: null,
      }],
    };
    const { dom, store, taskDetailsUI } = createHarness({
      role: "technician",
      permissions: { "jobs.view": true, "tasks.change_status": true },
      records: [inProgressTask],
      onItemStatusUpdated: vi.fn(async () => {}),
    });
    dom.window.document.getElementById("taskList")!.innerHTML =
      taskDetailsUI.renderAction(inProgressTask);
    dom.window.document.querySelector<HTMLButtonElement>("[data-view-task]")!.click();
    const select = dom.window.document.querySelector("[data-item-status-id]") as HTMLSelectElement;
    select.value = "done";
    select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(store.updateItemStatus).toHaveBeenCalledWith("job-1", "item-1", "done");
    expect(dom.window.document.getElementById("statusDialog")).toBeNull();
    expect(select.value).toBe("done");
    expect(select.dataset.currentStatus).toBe("done");
    expect(dom.window.document.querySelector(
      ".s-task-details-report-cell a.s-report-link",
    )?.textContent).toBe("Report");
    expect(dom.window.document.querySelector(
      ".s-task-details-item-actions a[href='/report?itemId=item-1']",
    )).not.toBeNull();
  });

  it.each(["admin", "store", "user", "head_technician", "technician", "intern"])(
    "shows SO status as read-only for %s because it is derived from S/N statuses",
    role => {
      const { dom, taskDetailsUI } = createHarness({ role });
      dom.window.document.getElementById("taskDetailsContent")!.innerHTML =
        taskDetailsUI.renderDetails(task);

      expect(dom.window.document.querySelector("[data-job-status-id]")).toBeNull();
      expect(dom.window.document.querySelector(".s-task-details-status-value")?.textContent)
        .toContain("คำนวณจากสถานะ S/N");
    },
  );

  it("lets Intern open Report only for a completed S/N assigned as Assistant", () => {
    const { dom, taskDetailsUI } = createHarness({ role: "intern" });
    const completedTask = {
      ...task,
      status: "done",
      items: [{
        ...task.items[0],
        status: "done",
        assignedUserId: "someone-else",
        assistantUserId: "current-user",
      }],
    };
    const details = taskDetailsUI.renderDetails(
      completedTask,
      undefined,
      (record, item) => taskDetailsUI.canOpenReportForm(record, item, {
        id: "current-user",
        role: "intern",
      }),
    );
    dom.window.document.getElementById("taskDetailsContent")!.innerHTML = details;

    expect(dom.window.document.querySelector("#taskDetailsContent a[href='/report?itemId=item-1']"))
      .not.toBeNull();
    expect(dom.window.document.querySelector("#taskDetailsContent .s-task-details-report-cell .s-report-link"))
      .not.toBeNull();
    expect(dom.window.document.querySelector("#taskDetailsContent a[href*='edit=']")).toBeNull();
    expect(dom.window.document.querySelector("#taskDetailsContent form, #taskDetailsContent input"))
      .toBeNull();
  });

  it("does not show Report links to Intern assigned only as Main Technician", () => {
    const { dom, taskDetailsUI } = createHarness({ role: "intern" });
    const completedTask = {
      ...task,
      status: "done",
      items: [{
        ...task.items[0],
        status: "done",
        assignedUserId: "current-user",
        assistantUserId: "someone-else",
      }],
    };
    const details = taskDetailsUI.renderDetails(
      completedTask,
      undefined,
      (record, item) => taskDetailsUI.canOpenReportForm(record, item, {
        id: "current-user",
        role: "intern",
      }),
    );
    dom.window.document.getElementById("taskDetailsContent")!.innerHTML = details;

    expect(dom.window.document.querySelector("#taskDetailsContent a[href='/report?itemId=item-1']"))
      .toBeNull();
    expect(dom.window.document.querySelector("#taskDetailsContent .s-task-details-report-cell .s-report-link"))
      .toBeNull();
  });

  it("does not filter SO details by technician assignment or mutate task data", () => {
    const original = JSON.stringify(task);
    const { dom, store, taskDetailsUI } = createHarness({
      role: "user",
      permissions: { "jobs.view": true, "progress.view": false },
    });
    dom.window.document.getElementById("taskList")!.innerHTML = taskDetailsUI.renderAction(task);
    click(dom, "[data-view-task]");

    expect(dom.window.document.getElementById("taskDetailsDialog")?.hidden).toBe(false);
    expect(dom.window.document.getElementById("taskDetailsContent")?.textContent).toContain("SN-001");
    expect(JSON.stringify(task)).toBe(original);
    expect(store.hasPermission).toHaveBeenCalledWith("jobs.view");
  });
});
