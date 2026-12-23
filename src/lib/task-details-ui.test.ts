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
  permissions = { "jobs.view": true, "progress.view": true },
  records = [task],
}: {
  role?: string;
  permissions?: Record<string, boolean>;
  records?: typeof task[];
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
  };
  const store = {
    hasPermission: vi.fn(permission => permissions[permission] === true),
    ...mutationCalls,
  };
  const context = {
    window: dom.window,
    document: dom.window.document,
    TaskStore: store,
  };
  runInNewContext(detailsSource, context);
  const taskDetailsUI = (dom.window as unknown as {
    TaskDetailsUI: {
      renderAction: (item: typeof task) => string;
      renderDetails: (
        item: typeof task,
        actions?: string,
        renderItemActions?: (
          record: typeof task,
          item: typeof task.items[number],
        ) => { main?: string; assistant?: string } | null,
        canOpenReportForm?: (
          record: typeof task,
          item: typeof task.items[number],
        ) => boolean,
      ) => string;
      setup: (options: {
        getTask: (id: string) => typeof task | undefined;
        canOpenReportForm?: (
          record: typeof task,
          item: typeof task.items[number],
        ) => boolean;
      }) => void;
    };
  }).TaskDetailsUI;
  taskDetailsUI.setup({
    getTask: id => records.find(record => String(record.id) === String(id)),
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

  it("renders one six-column row per S/N and restricts the Forms action to eligible S/Ns", () => {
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
        "",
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
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelectorAll("td")).toHaveLength(6);
    expect(rows[0].children[0].textContent).toBe("SO-001");
    expect(rows[0].children[1].textContent).toContain("SN-001");
    expect(rows[0].children[2].textContent).toContain("Main Tech");
    expect(rows[0].children[3].textContent).toContain("Assistant Tech");
    expect(rows[0].querySelector("[data-item-progress]")?.getAttribute("data-serial-number"))
      .toBe("SN-001");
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

  it("adds the existing Report page for each completed S/N", () => {
    const { taskDetailsUI } = createHarness();
    expect(taskDetailsUI.renderDetails(task)).toContain('data-job-history="job-1"');
    const completedTask = {
      ...task,
      status: "done",
      items: [{ ...task.items[0], status: "done" }],
    };
    const details = taskDetailsUI.renderDetails(completedTask);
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
    expect(taskDetailsUI.renderDetails(task, "", controls))
      .toContain('data-item-main-assignee="item-1"');
    expect(taskDetailsUI.renderDetails(task, "", controls))
      .toContain('data-item-assistant-assignee="item-1"');
  });

  it("lets Intern open the existing Report page without adding report mutation controls", () => {
    const { dom, taskDetailsUI } = createHarness({ role: "intern" });
    const completedTask = {
      ...task,
      status: "done",
      items: [{ ...task.items[0], status: "done" }],
    };
    const details = taskDetailsUI.renderDetails(completedTask);
    dom.window.document.getElementById("taskDetailsContent")!.innerHTML = details;

    expect(dom.window.document.querySelector("#taskDetailsContent a[href='/report?itemId=item-1']"))
      .not.toBeNull();
    expect(dom.window.document.querySelector("#taskDetailsContent a[href*='edit=']")).toBeNull();
    expect(dom.window.document.querySelector("#taskDetailsContent form, #taskDetailsContent input"))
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
