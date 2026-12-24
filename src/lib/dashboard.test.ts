import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

type DashboardApi = {
  getNavigation: (role: string, permissions: Record<string, boolean>) => Record<string, boolean>;
  applyPageMode: (document: Document, pathname: string) => string;
  getDashboardTasks: (
    tasks: Record<string, unknown>[],
    user: { id: string; role: string },
  ) => Record<string, unknown>[] | null;
  getStatusOptions: (status: unknown) => string;
  matchesTaskFilter: (
    task: Record<string, unknown>,
    filter: string,
    user: { id: string },
  ) => boolean;
  getStatusSummary: (
    tasks: Record<string, unknown>[],
  ) => { total: number; counts: Record<string, number> } | null;
  getRecentTasks: (
    tasks: Record<string, unknown>[],
    limit?: number,
  ) => Record<string, unknown>[] | null;
  renderSummaryCards: (
    container: HTMLElement,
    tasks: Record<string, unknown>[],
  ) => { total: number; counts: Record<string, number> } | null;
  renderStatusChart: (
    container: HTMLElement,
    tasks: Record<string, unknown>[],
  ) => { total: number; counts: Record<string, number> } | null;
  renderStatusChartError: (container: HTMLElement, message: string) => void;
};

type AppShellApi = {
  getNavigation: (permissions: Record<string, boolean>) => { key: string; path: string }[];
  getRoleLabel: (role: string) => string;
  mount: () => Promise<void>;
  setAvatar: (image: HTMLImageElement, avatarUrl?: string | null) => void;
};

const dashboardSource = readFileSync(
  new URL("../../public/js/core/dashboard.js", import.meta.url),
  "utf8",
);
const appShellSource = readFileSync(
  new URL("../../public/js/core/app-shell.js", import.meta.url),
  "utf8",
);
const servicesSource = readFileSync(
  new URL("../../public/services.html", import.meta.url),
  "utf8",
);
const servicesCssSource = readFileSync(
  new URL("../../public/css/services.css", import.meta.url),
  "utf8",
);
const workSource = readFileSync(
  new URL("../../public/Work.html", import.meta.url),
  "utf8",
);
const mainSource = readFileSync(
  new URL("../../public/js/main.js", import.meta.url),
  "utf8",
);
const taskDetailsSource = readFileSync(
  new URL("../../public/js/tasks/task-details-ui.js", import.meta.url),
  "utf8",
);

function createDashboard() {
  const context: { window: { AppDashboard?: DashboardApi } } = { window: {} };
  runInNewContext(dashboardSource, context);
  if (!context.window.AppDashboard) throw new Error("Dashboard module was not initialized");
  return context.window.AppDashboard;
}

function createAppShell() {
  const context: { window: { AppShell?: AppShellApi } } = { window: {} };
  runInNewContext(appShellSource, context);
  if (!context.window.AppShell) throw new Error("App shell module was not initialized");
  return context.window.AppShell;
}

function createStatusChart() {
  const dom = new JSDOM(`
    <section id="chart">
      <p id="statusChartMessage"></p>
      <div id="statusChartVisual" hidden>
        <div id="statusChartPie"></div>
        <strong id="statusChartTotal"></strong>
        <ul id="statusChartLegend"></ul>
      </div>
    </section>
  `);
  const container = dom.window.document.getElementById("chart");
  if (!container) throw new Error("Dashboard chart container was not created");
  return container;
}

function createSummaryCards() {
  const dom = new JSDOM(`
    <section id="summary" aria-busy="true">
      <p id="dashboardSummaryMessage" data-state="loading"></p>
      <div id="dashboardSummaryCards" hidden>
        <strong data-dashboard-count="total">—</strong>
        <strong data-dashboard-count="waiting">—</strong>
        <strong data-dashboard-count="progress">—</strong>
        <strong data-dashboard-count="done">—</strong>
      </div>
    </section>
  `);
  const container = dom.window.document.getElementById("summary");
  if (!container) throw new Error("Dashboard summary container was not created");
  return container;
}

type MainDashboardOptions = {
  permissions?: Record<string, boolean>;
  includeTaskForm?: boolean;
  timezoneBoundary?: boolean;
};

async function loadMainDashboard(
  taskResult: Record<string, unknown>[] | Error | Promise<Record<string, unknown>[]>,
  role = "user",
  options: MainDashboardOptions = {},
) {
  const taskForm = options.includeTaskForm ? `
    <form id="taskForm">
      <input id="department" name="department">
      <input id="date" name="date" type="date">
      <input id="dueAt" name="dueAt" type="date">
      <button id="saveButton" type="submit" hidden>บันทึก</button>
    </form>
  ` : "";
  const dom = new JSDOM(`
    <button id="toggleTaskSelection" aria-pressed="false" hidden>เลือกหลายรายการ</button>
    <div id="selectionActions" hidden>
      <span id="selectedTaskCount">0</span>
      <button id="openBulkEdit" type="button"></button>
      <button id="deleteSelectedTasks" type="button"></button>
      <button id="clearTaskSelection" type="button"></button>
    </div>
    <section id="dashboardSummary" aria-busy="true">
      <p id="dashboardSummaryMessage" data-state="loading">กำลังโหลดข้อมูล SO...</p>
      <div id="dashboardSummaryCards" hidden>
        <strong data-dashboard-count="total">—</strong>
        <strong data-dashboard-count="waiting">—</strong>
        <strong data-dashboard-count="progress">—</strong>
        <strong data-dashboard-count="done">—</strong>
      </div>
    </section>
    <table><tbody id="dashboardRecentTaskList"></tbody></table>
    <table><tbody id="taskList"></tbody></table>
    <div id="taskSummary"></div>
    <div id="taskPagination"></div>
    <select id="sortFilter"><option value="newest">Latest</option><option value="all">All</option></select>
    ${taskForm}
    <div id="taskDetailsDialog" hidden>
      <h2 id="taskDetailsTitle"></h2>
      <p id="taskDetailsMessage"></p>
      <div id="taskDetailsContent"></div>
      <button id="closeTaskDetails" type="button">ปิด</button>
    </div>
    <section id="statusChart" aria-busy="true">
      <p id="statusChartMessage" data-state="loading">กำลังโหลดข้อมูลสถานะ SO...</p>
      <div id="statusChartVisual" hidden>
        <div id="statusChartPie"></div>
        <strong id="statusChartTotal">0</strong>
        <ul id="statusChartLegend"></ul>
      </div>
    </section>
  `, { url: "http://localhost/install" });
  const permissions = { "dashboard.view": true, "jobs.view": true, ...options.permissions };
  const taskStore = {
    getPermissions: async () => permissions,
    getAll: async () => {
      if (taskResult instanceof Error) throw taskResult;
      return taskResult;
    },
    hasPermission: (permission: string) => permissions[permission as keyof typeof permissions] === true,
  };
  const appAuth = {
    requireProtectedPage: async () => true,
    getCurrentUser: () => ({ id: "current-user", firstName: "Test", lastName: "User", role }),
  };
  const appShell = { mount: async () => undefined, showError: () => undefined };
  const context: Record<string, unknown> = {
    window: dom.window,
    document: dom.window.document,
    NodeFilter: dom.window.NodeFilter,
    AppAuth: appAuth,
    AppShell: appShell,
    TaskStore: taskStore,
    AppDialogs: { alert: () => undefined },
    SiteUpdates: { getAll: async () => ({ unreadCount: 0, updates: [] }) },
    URLSearchParams,
  };
  if (options.timezoneBoundary) {
    const LocalDate = class extends Date {
      constructor(value?: string | number) {
        super(value === undefined ? Date.parse("2025-12-31T17:00:00.000Z") : value);
      }

      getFullYear() { return 2026; }
      getMonth() { return 0; }
      getDate() { return 1; }
    };
    context.Date = LocalDate;
  }

  runInNewContext(dashboardSource, { window: dom.window });
  runInNewContext(taskDetailsSource, {
    window: dom.window,
    document: dom.window.document,
    TaskStore: taskStore,
    AppAuth: appAuth,
  });
  runInNewContext(mainSource, context);
  if (dom.window.document.readyState === "loading") {
    await new Promise(resolve => dom.window.document.addEventListener("DOMContentLoaded", resolve, { once: true }));
  } else {
    dom.window.document.dispatchEvent(new dom.window.Event("DOMContentLoaded", { bubbles: true }));
  }
  await new Promise(resolve => setTimeout(resolve, 0));
  return dom;
}

const jobs: Record<string, unknown>[] = [
  {
    id: "job-1",
    createdById: "user-1",
    technicianId: "head-1",
    status: "waiting",
    items: [
      { id: "item-1", assignedUserId: "tech-1", assistantUserId: null, status: "progress" },
      { id: "item-2", assignedUserId: null, assistantUserId: null, status: "waiting" },
    ],
  },
  {
    id: "job-2",
    createdById: "user-2",
    technicianId: "head-2",
    status: "done",
    items: [
      { id: "item-3", assignedUserId: "tech-1", assistantUserId: "intern-1", status: "done" },
    ],
  },
];

describe("job filtering and permissions", () => {
  it("shows assigned and created filters without narrowing the all-jobs view", () => {
    const dashboard = createDashboard();

    expect(dashboard.matchesTaskFilter(jobs[0], "all", { id: "intern-1" })).toBe(true);
    expect(dashboard.matchesTaskFilter(jobs[0], "assigned", { id: "intern-1" })).toBe(false);
    expect(dashboard.matchesTaskFilter(jobs[1], "assigned", { id: "intern-1" })).toBe(true);
    expect(dashboard.matchesTaskFilter(jobs[0], "created", { id: "user-1" })).toBe(true);
    expect(dashboard.matchesTaskFilter(jobs[1], "created", { id: "user-1" })).toBe(false);
    expect(dashboard.matchesTaskFilter(jobs[0], "unassigned", { id: "head-1" })).toBe(true);
    expect(dashboard.matchesTaskFilter(jobs[1], "unassigned", { id: "head-1" })).toBe(false);
    expect(dashboard.matchesTaskFilter(jobs[0], "waiting", { id: "user-1" })).toBe(true);
  });

  it("derives navigation from permissions and only exposes role-specific links", () => {
    const dashboard = createDashboard();
    const permissions = { "jobs.view": true, "jobs.create": true, "users.manage": true, "trash.view": false };

    expect(JSON.parse(JSON.stringify(dashboard.getNavigation("admin", permissions)))).toEqual({
      jobs: true,
      create: true,
      staff: true,
      trash: false,
      created: false,
      unassigned: false,
      assigned: false,
    });
    expect(JSON.parse(JSON.stringify(dashboard.getNavigation("intern", { "jobs.view": true })))).toMatchObject({
      jobs: true,
      create: false,
      staff: false,
      assigned: true,
    });
    expect(JSON.parse(JSON.stringify(dashboard.getNavigation("user", {})))).toMatchObject({
      jobs: false,
      create: false,
      staff: false,
      assigned: false,
    });
  });

  it.each(["admin", "store", "user", "head_technician", "technician", "intern"])(
    "keeps the all-jobs route available to %s with jobs.view",
    role => {
      expect(createDashboard().getNavigation(role, { "jobs.view": true }).jobs).toBe(true);
    },
  );

  it("shows only the route-specific sections and marks its navigation item active", () => {
    const dom = new JSDOM(servicesSource);
    const dashboard = createDashboard();
    const document = dom.window.document;
    const dashboardStats = document.getElementById("statusChart");
    const jobsTable = document.querySelector<HTMLElement>("#taskList")
      ?.closest<HTMLElement>('[data-page-section="jobs"]');
    const jobsToolbar = document.querySelector<HTMLElement>(".s-toolbar");
    const storeFilter = document.querySelector<HTMLElement>('[data-role-filter="store"]');

    expect(servicesSource).toContain('id="statusChart"');
    expect(appShellSource).toContain("path: '/install'");
    expect(appShellSource).toContain("path: '/services'");
    expect(appShellSource).toContain("path: '/report'");
    expect(dashboard.applyPageMode(document, "/install")).toBe("dashboard");
    expect(document.title).toBe("Dashboard | Install");
    expect(dashboardStats?.hidden).toBe(false);
    expect(jobsTable?.hidden).toBe(true);
    expect(document.getElementById("reports")).toBeNull();
    expect(document.querySelectorAll(".dashboard-summary-card")).toHaveLength(4);
    expect(jobsToolbar?.hidden).toBe(true);
    expect(dashboard.applyPageMode(document, "/services")).toBe("jobs");
    expect(document.title).toBe("งานทั้งหมด | Install");
    expect(dashboardStats?.hidden).toBe(true);
    expect(jobsTable?.hidden).toBe(false);
    expect(jobsToolbar?.hidden).toBe(false);
    expect(storeFilter?.hidden).toBe(true);
  });

  it("renders four job columns and opens the existing SO details from any row cell", async () => {
    const document = new JSDOM(servicesSource).window.document;
    const allJobsTable = document.querySelector("#taskList")?.closest("table");
    const headers = [...(allJobsTable?.querySelectorAll("thead th") || [])]
      .map(header => header.textContent?.trim());
    expect(headers).toEqual([
      "เลขที่งาน (SO Number)",
      "ชื่อลูกค้า (Customer Name)",
      "วันที่สร้าง (Created Date)",
      "วันที่จัดส่ง (Delivery Date)",
    ]);

    const dom = await loadMainDashboard([{
      id: "job-1",
      taskId: "SO-001",
      customerName: "Example Customer",
      date: "2026-01-01",
      dueAt: "2026-01-10",
      status: "progress",
      department: "Requester details",
      detail: "Work description",
      items: [{
        id: "item-1",
        serialNumber: "SN-001",
        itemName: "Machine type",
        status: "waiting",
      }],
    }]);
    const row = dom.window.document.querySelector<HTMLTableRowElement>("#taskList [data-task-row]");
    expect(row?.cells).toHaveLength(4);
    expect(row?.textContent).toContain("SO-001");
    expect(row?.cells[1].textContent).toBe("Example Customer");
    expect(row?.textContent).toContain("2026-01-01");
    expect(row?.textContent).toContain("2026-01-10");
    expect(row?.textContent).not.toContain("Requester details");
    expect(row?.textContent).not.toContain("Work description");
    expect(row?.textContent).not.toContain("SN-001");
    expect(row?.querySelector(".task-select-button, [data-select-task]")).toBeNull();

    row?.cells[1].click();
    expect(dom.window.document.getElementById("taskDetailsDialog")?.hidden).toBe(false);
    expect(dom.window.document.getElementById("taskDetailsContent")?.textContent)
      .toContain("Requester details");
    expect(dom.window.document.getElementById("taskDetailsContent")?.textContent)
      .toContain("SN-001");
    dom.window.close();
  });

  it("keeps the All Jobs columns readable in the responsive table wrapper", () => {
    expect(servicesCssSource).toMatch(/#activeTasksView \.s-table-box\s*\{\s*overflow-x:\s*auto/);
    expect(servicesCssSource).toMatch(/\.all-jobs-table th:nth-child\(2\)[\s\S]*?width:\s*32%/);
    expect(servicesCssSource).toMatch(/\.all-jobs-table td:nth-child\(2\)[\s\S]*?overflow-wrap:\s*anywhere/);
    expect(servicesCssSource).toContain("@media (max-width: 640px)");
    expect(servicesCssSource).toContain(".s-tools #toggleTaskSelection");
    expect(servicesCssSource).toMatch(/#toggleTaskSelection\s*\{\s*min-height:\s*44px/);
  });

  it("shows a dash for missing Customer Names and keeps Bulk selection without per-row circles", async () => {
    const dom = await loadMainDashboard([{
      id: "job-1",
      taskId: "SO-001",
      customerName: "",
      date: "2026-01-01",
      dueAt: "2026-01-10",
      status: "waiting",
    }], "admin", {
      permissions: { "tasks.edit": true, "tasks.delete": true },
    });
    const document = dom.window.document;
    const row = document.querySelector<HTMLTableRowElement>("#taskList [data-task-row]");
    const selectionModeButton = document.getElementById("toggleTaskSelection");
    const selectionActions = document.getElementById("selectionActions");

    expect(row?.cells[1].textContent).toBe("-");
    expect(row?.querySelector(".task-select-button, [data-select-task]")).toBeNull();
    expect(selectionModeButton?.hidden).toBe(false);
    selectionModeButton?.click();
    expect(selectionModeButton?.getAttribute("aria-pressed")).toBe("true");
    const selectableRow = document.querySelector<HTMLTableRowElement>("#taskList [data-task-row]");
    selectableRow?.cells[1].click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(document.getElementById("selectedTaskCount")?.textContent).toBe("1");
    expect(document.querySelector("#taskList [data-view-task]")?.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector("#taskList [data-task-row]")?.classList.contains("is-selected")).toBe(true);
    expect(document.getElementById("selectedTaskCount")?.textContent).toBe("1");
    expect(selectionActions?.hidden).toBe(false);
    expect(document.getElementById("taskDetailsDialog")?.hidden).toBe(true);

    selectionModeButton?.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(document.querySelector("#taskList [data-task-row]")?.classList.contains("is-selected")).toBe(false);
    expect(selectionActions?.hidden).toBe(true);
    dom.window.close();
  });

  it("retains local-calendar date defaults across a UTC day boundary and follows date changes", async () => {
    const dom = await loadMainDashboard([], "admin", {
      includeTaskForm: true,
      timezoneBoundary: true,
      permissions: { "tasks.create": true },
    });
    const document = dom.window.document;
    const createdDate = document.querySelector<HTMLInputElement>("#date");
    const deliveryDate = document.querySelector<HTMLInputElement>("#dueAt");

    expect(createdDate?.value).toBe("2026-01-01");
    expect(deliveryDate?.value).toBe("2026-01-01");
    expect(deliveryDate?.min).toBe("2026-01-01");

    if (!createdDate || !deliveryDate) throw new Error("SO date inputs were not created");
    createdDate.value = "2026-01-03";
    createdDate.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    expect(deliveryDate.value).toBe("2026-01-03");

    deliveryDate.value = "2026-01-05";
    deliveryDate.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    createdDate.value = "2026-01-04";
    createdDate.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    expect(deliveryDate.value).toBe("2026-01-05");
    dom.window.close();
  });

  it("keeps local SO pagination working with the updated row layout", async () => {
    const dom = await loadMainDashboard(Array.from({ length: 11 }, (_, index) => ({
      id: `job-${index + 1}`,
      taskId: `SO-${String(index + 1).padStart(3, "0")}`,
      customerName: `Customer ${index + 1}`,
      date: `2026-01-${String(index + 1).padStart(2, "0")}`,
      dueAt: `2026-02-${String(index + 1).padStart(2, "0")}`,
      status: "waiting",
    })));
    const document = dom.window.document;

    expect(document.querySelectorAll("#taskList [data-task-row]")).toHaveLength(10);
    document.querySelector<HTMLButtonElement>('#taskPagination [data-task-page="2"]')?.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(document.querySelectorAll("#taskList [data-task-row]")).toHaveLength(1);
    expect(document.querySelector("#taskList [data-task-row]")?.textContent).toContain("SO-001");
    dom.window.close();
  });

  it.each(["admin", "store", "user", "head_technician", "technician", "intern"])(
    "keeps the Report page available and gates the Forms action by existing eligibility (%s)",
    async role => {
      const dom = await loadMainDashboard([{
        id: "job-report",
        taskId: "SO-REPORT",
        date: "2026-01-01",
        dueAt: "2026-01-10",
        status: "done",
        technicianId: role === "head_technician" ? "current-user" : "other-supervisor",
        items: [{
          id: "item-report",
          serialNumber: "SN-REPORT",
          itemName: "Computer",
          status: "done",
          assignedUserId: "other-main",
          assistantUserId: ["technician", "intern"].includes(role) ? "current-user" : null,
        }],
      }], role);
      dom.window.document.querySelector<HTMLButtonElement>("[data-view-task]")?.click();

      const details = dom.window.document.getElementById("taskDetailsContent");
      expect(Boolean(details?.querySelector('a[href="/report?itemId=item-report"]')))
        .toBe(["admin", "head_technician", "technician"].includes(role));
      expect(Boolean(details?.querySelector('a[href^="https://forms.office.com"]')))
        .toBe(["admin", "head_technician", "technician"].includes(role));
    },
  );

  it("withholds S/N Report actions until that S/N is done", async () => {
    const dom = await loadMainDashboard([{
      id: "job-report",
      taskId: "SO-REPORT",
      status: "done",
      items: [{
        id: "item-report",
        serialNumber: "SN-REPORT",
        status: "progress",
        assignedUserId: "current-user",
      }],
    }], "admin");
    dom.window.document.querySelector<HTMLButtonElement>("[data-view-task]")?.click();

    const details = dom.window.document.getElementById("taskDetailsContent");
    expect(details?.querySelector('a[href="/report?itemId=item-report"]')).toBeNull();
    expect(details?.querySelector('a[href^="https://forms.office.com"]')).toBeNull();
  });

  it.each(["waiting", "progress", "done"])(
    "shows the eligible S/N Report in Dashboard details when the SO is %s",
    async status => {
      const dom = await loadMainDashboard([{
        id: "job-report",
        taskId: "SO-REPORT",
        status,
        items: [{
          id: "item-report",
          serialNumber: "SN-REPORT",
          status: "done",
          assignedUserId: "current-user",
        }],
      }], "technician");

      const dashboardReport = dom.window.document.querySelector(
        "#dashboardRecentTaskList .s-dashboard-status-cell .s-report-link",
      );
      expect(Boolean(dashboardReport)).toBe(status === "done");

      dom.window.document.querySelector<HTMLButtonElement>("[data-view-task]")?.click();
      const serialReport = dom.window.document.querySelector<HTMLAnchorElement>(
        "#taskDetailsContent .s-task-details-report-cell a[href^='https://forms.office.com']",
      );
      expect(serialReport?.textContent).toBe("Report");
      expect(serialReport?.target).toBe("_blank");
      expect(serialReport?.href).toBe(
        "https://forms.office.com/Pages/ResponsePage.aspx?id=2uUTEl7hvEuifzF4LivwD51sBwGMfQNOgirdMyiL2txUQ1FYSDBOSFA4VzY1SlU4TTM3TUhWQVZUTC4u&origin=QRCode",
      );
      dom.window.close();
    },
  );

  it("provides only the next valid SO status transition", () => {
    const dashboard = createDashboard();

    expect(mainSource).not.toContain("statusOrder");
    expect(dashboard.getStatusOptions("waiting"))
      .toBe('<option value="progress" selected>กำลังดำเนินการ</option>');
    expect(dashboard.getStatusOptions("progress"))
      .toBe('<option value="done" selected>เสร็จแล้ว</option>');
  });

  it("summarizes all SO statuses and selects recent jobs without mutating source order", () => {
    const dashboard = createDashboard();
    const tasks = [
      { taskId: "SO-OLD", status: "waiting", createdAt: "2026-01-01T00:00:00Z" },
      { taskId: "SO-NEW", status: "done", createdAt: "2026-01-03T00:00:00Z" },
      { taskId: "SO-MID", status: "progress", createdAt: "2026-01-02T00:00:00Z" },
    ];

    expect(dashboard.getStatusSummary(tasks)).toEqual({
      total: 3,
      counts: { waiting: 1, progress: 1, done: 1 },
    });
    expect(dashboard.getRecentTasks(tasks, 2)?.map(task => task.taskId)).toEqual(["SO-NEW", "SO-MID"]);
    expect(tasks.map(task => task.taskId)).toEqual(["SO-OLD", "SO-NEW", "SO-MID"]);
    expect(dashboard.getStatusSummary([...tasks, { status: "unknown" }])).toBeNull();
  });

  it("renders empty and populated summary cards from the complete SO list", () => {
    const dashboard = createDashboard();
    const container = createSummaryCards();

    expect(dashboard.renderSummaryCards(container, [
      { status: "waiting" },
      { status: "progress" },
      { status: "done" },
      { status: "done" },
    ])).toEqual({ total: 4, counts: { waiting: 1, progress: 1, done: 2 } });
    expect([...container.querySelectorAll("[data-dashboard-count]")].map(item => item.textContent))
      .toEqual(["4", "1", "1", "2"]);
    expect(container.querySelector<HTMLElement>("#dashboardSummaryCards")?.hidden).toBe(false);
    expect(container.querySelector<HTMLElement>("#dashboardSummaryMessage")?.hidden).toBe(true);
    expect(container.getAttribute("aria-busy")).toBe("false");

    dashboard.renderSummaryCards(container, []);
    expect(container.querySelector<HTMLElement>("#dashboardSummaryMessage")?.dataset.state).toBe("empty");
    expect(container.querySelector("#dashboardSummaryMessage")?.textContent).toBe("ยังไม่มีข้อมูล SO");
    expect(container.querySelector("[data-dashboard-count='total']")?.textContent).toBe("0");
  });

  it.each(["done", null, undefined, "", "  ", "unknown"])(
    "offers no SO status transition for %p",
    status => {
      expect(createDashboard().getStatusOptions(status)).toBe("");
    },
  );

  it("renders the status pie and exact legend from API SO data", () => {
    const dashboard = createDashboard();
    const container = createStatusChart();
    const result = dashboard.renderStatusChart(container, [
      { status: "waiting" },
      { status: "progress" },
      { status: "progress" },
      { status: "done" },
    ]);

    expect(result).toEqual({ total: 4, counts: { waiting: 1, progress: 2, done: 1 } });
    expect(container.querySelector("#statusChartTotal")?.textContent).toBe("4");
    expect(container.querySelector("#statusChartPie")?.getAttribute("aria-label"))
      .toBe("รอดำเนินการ 1 รายการ, กำลังดำเนินการ 2 รายการ, เสร็จแล้ว 1 รายการ");
    expect([...container.querySelectorAll(".status-chart-legend-item")].map(item => [
      item.querySelector(".status-chart-label")?.textContent,
      item.querySelector("strong")?.textContent,
      item.querySelector("small")?.textContent,
    ])).toEqual([
      ["รอดำเนินการ", "1", "25.0%"],
      ["กำลังดำเนินการ", "2", "50.0%"],
      ["เสร็จแล้ว", "1", "25.0%"],
    ]);
    expect(container.querySelector<HTMLElement>("#statusChartVisual")?.hidden).toBe(false);
    expect(container.querySelector<HTMLElement>("#statusChartMessage")?.hidden).toBe(true);
  });

  it("shows a zero summary and an empty state without inventing chart values", () => {
    const dashboard = createDashboard();
    const container = createStatusChart();

    expect(dashboard.renderStatusChart(container, [])).toEqual({
      total: 0,
      counts: { waiting: 0, progress: 0, done: 0 },
    });
    expect(container.querySelector<HTMLElement>("#statusChartMessage")?.dataset.state).toBe("empty");
    expect(container.querySelector("#statusChartMessage")?.textContent).toBe("ยังไม่มีข้อมูลงาน");
    expect(container.querySelector("#statusChartTotal")?.textContent).toBe("0");
    expect(container.querySelector<HTMLElement>("#statusChartVisual")?.hidden).toBe(false);
    expect(container.querySelector<HTMLElement>("#statusChartPie")?.hidden).toBe(true);
    expect(container.querySelector<HTMLElement>("#statusChartLegend")?.hidden).toBe(true);

    expect(dashboard.renderStatusChart(container, [{ status: "unknown" }])).toBeNull();
    expect(container.querySelector<HTMLElement>("#statusChartMessage")?.dataset.state).toBe("error");
    expect(container.querySelector<HTMLElement>("#statusChartVisual")?.hidden).toBe(true);
    expect(container.querySelector("#statusChartMessage")?.textContent)
      .toContain("ไม่แสดงสัดส่วนที่คลาดเคลื่อน");
  });

  it("renders API failures as errors rather than empty data", () => {
    const dashboard = createDashboard();
    const container = createStatusChart();

    dashboard.renderStatusChart(container, []);
    dashboard.renderStatusChartError(container, "โหลดข้อมูล SO ไม่สำเร็จ");

    expect(container.querySelector<HTMLElement>("#statusChartMessage")?.dataset.state).toBe("error");
    expect(container.querySelector("#statusChartMessage")?.textContent).toBe("โหลดข้อมูล SO ไม่สำเร็จ");
    expect(container.querySelector<HTMLElement>("#statusChartVisual")?.hidden).toBe(true);
  });

  it("shows the initial loading state while the dashboard data is pending", () => {
    const document = new JSDOM(servicesSource).window.document;
    const chart = document.getElementById("statusChart");
    const message = document.getElementById("statusChartMessage");

    expect(chart?.getAttribute("aria-busy")).toBe("true");
    expect(message?.dataset.state).toBe("loading");
    expect(message?.hidden).toBe(false);
  });

  it("keeps the loading state visible until the SO API resolves", async () => {
    let resolveTasks: (tasks: Record<string, unknown>[]) => void = () => undefined;
    const pendingTasks = new Promise<Record<string, unknown>[]>(resolve => {
      resolveTasks = resolve;
    });
    const dom = await loadMainDashboard(pendingTasks);
    const document = dom.window.document;

    expect(document.querySelector("#statusChart")?.getAttribute("aria-busy")).toBe("true");
    expect(document.querySelector<HTMLElement>("#statusChartMessage")?.dataset.state).toBe("loading");
    expect(document.querySelector("#dashboardSummary")?.getAttribute("aria-busy")).toBe("true");

    resolveTasks([]);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(document.querySelector("#statusChart")?.getAttribute("aria-busy")).toBe("false");
    expect(document.querySelector<HTMLElement>("#statusChartMessage")?.dataset.state).toBe("empty");

    dom.window.close();
  });

  it.each(["admin", "store", "head_technician", "technician", "intern", "user"])(
    "keeps the Dashboard operational for %s when the SO API returns an empty list",
    async role => {
      const dom = await loadMainDashboard([], role);
      const document = dom.window.document;

      expect(document.querySelector("#statusChart")?.getAttribute("aria-busy")).toBe("false");
      expect(document.querySelector<HTMLElement>("#statusChartMessage")?.dataset.state).toBe("empty");
      expect(document.querySelector("#statusChartTotal")?.textContent).toBe("0");
      expect(document.querySelector("[data-dashboard-count='total']")?.textContent).toBe("0");
      expect(document.querySelector("#dashboardRecentTaskList")?.textContent).toContain("ยังไม่มี SO");
      expect(document.querySelector("#taskList")?.textContent).toContain("ยังไม่มี SO");
      expect(document.querySelector<HTMLElement>("#statusChartVisual")?.hidden).toBe(false);

      dom.window.close();
    },
  );

  it("shows the Dashboard error state when the SO API rejects", async () => {
    const dom = await loadMainDashboard(new Error("API unavailable"));
    const document = dom.window.document;

    expect(document.querySelector("#statusChart")?.getAttribute("aria-busy")).toBe("false");
    expect(document.querySelector<HTMLElement>("#statusChartMessage")?.dataset.state).toBe("error");
    expect(document.querySelector("#statusChartMessage")?.textContent)
      .toContain("โหลดข้อมูล SO ไม่สำเร็จ");
    expect(document.querySelector<HTMLElement>("#statusChartVisual")?.hidden).toBe(true);
    expect(document.querySelector<HTMLElement>("#dashboardSummaryMessage")?.dataset.state).toBe("error");
    expect(document.querySelector("#dashboardRecentTaskList")?.textContent).toContain("โหลดข้อมูล SO ไม่สำเร็จ");

    dom.window.close();
  });

  it("renders the five latest SOs in Dashboard with existing detail navigation", async () => {
    const dom = await loadMainDashboard([
      { id: "job-1", taskId: "SO-OLD", date: "2026-01-01", createdAt: "2026-01-01T00:00:00Z", dueAt: "2026-01-04", status: "waiting" },
      { id: "job-2", taskId: "SO-MID", date: "2026-01-02", createdAt: "2026-01-02T00:00:00Z", dueAt: "2026-01-05", status: "progress" },
      { id: "job-3", taskId: "SO-NEW", date: "2026-01-03", createdAt: "2026-01-03T00:00:00Z", dueAt: "2026-01-06", status: "done" },
      { id: "job-4", taskId: "SO-NEWER", date: "2026-01-04", createdAt: "2026-01-04T00:00:00Z", dueAt: "2026-01-07", status: "waiting" },
      { id: "job-5", taskId: "SO-MIDPLUS", date: "2026-01-05", createdAt: "2026-01-05T00:00:00Z", dueAt: "2026-01-08", status: "progress" },
      { id: "job-6", taskId: "SO-LATEST", date: "2026-01-06", createdAt: "2026-01-06T00:00:00Z", dueAt: "2026-01-09", status: "done" },
    ]);
    const document = dom.window.document;
    const rows = [...document.querySelectorAll("#dashboardRecentTaskList [data-task-row]")];

    expect(rows.map(row => row.textContent?.replace(/\s+/g, " ").trim())).toEqual([
      expect.stringContaining("SO-LATEST"),
      expect.stringContaining("SO-MIDPLUS"),
      expect.stringContaining("SO-NEWER"),
      expect.stringContaining("SO-NEW"),
      expect.stringContaining("SO-MID"),
    ]);
    expect(rows).toHaveLength(5);
    expect(rows.every(row => row.querySelectorAll("td").length === 4)).toBe(true);

    rows[0].querySelector<HTMLTableCellElement>("td:nth-child(2)")?.click();
    expect(document.getElementById("taskDetailsDialog")?.hidden).toBe(false);
    expect(document.getElementById("taskDetailsTitle")?.textContent).toContain("SO-LATEST");

    dom.window.close();
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["empty string", ""],
    ["whitespace", " \t "],
    ["unknown status", "unknown"],
  ])("fails closed when an SO has %s status", (_label, status) => {
    const dashboard = createDashboard();
    const container = createStatusChart();

    expect(dashboard.renderStatusChart(container, [{ status }])).toBeNull();
    expect(container.querySelector<HTMLElement>("#statusChartMessage")?.dataset.state).toBe("error");
    expect(container.querySelector<HTMLElement>("#statusChartVisual")?.hidden).toBe(true);
  });

  it("does not render a partial chart when valid and malformed SO statuses are mixed", () => {
    const dashboard = createDashboard();
    const container = createStatusChart();

    expect(dashboard.renderStatusChart(container, [
      { status: "waiting" },
      { status: "progress" },
      { status: null },
    ])).toBeNull();
    expect(container.querySelector<HTMLElement>("#statusChartMessage")?.dataset.state).toBe("error");
    expect(container.querySelector<HTMLElement>("#statusChartVisual")?.hidden).toBe(true);
  });

  it("only exposes shared navigation links granted by current permissions", () => {
    const shell = createAppShell();

    expect(shell.getNavigation({
      "jobs.view": true,
      "dashboard.view": false,
      "users.manage": false,
    }).map(({ key, path }) => [key, path])).toEqual([
      ["dashboard", "/install"],
      ["jobs", "/services"],
      ["profile", "/profile"],
    ]);
    expect(appShellSource).toContain("report: { title: 'รายงาน', path: '/report' }");
    expect(appShellSource).toContain("pathname === '/report' || pathname === '/Report.html'");
    expect(shell.getNavigation({}).map(({ key }) => key)).toEqual(["profile"]);
    expect(shell.getNavigation({ "dashboard.view": true }).map(({ key }) => key))
      .not.toContain("dashboard");
    expect(shell.getNavigation({ "users.manage": true }).map(({ key }) => key))
      .toEqual(["staff", "profile"]);
    expect(shell.getRoleLabel("admin")).toBe("Admin");
    expect(shell.getRoleLabel("technician")).toBe("ช่างเทคนิค");
  });

  it("uses the PNG avatar for missing and broken shared-header images", () => {
    const shell = createAppShell();
    const dom = new JSDOM("<img alt=''>");
    const image = dom.window.document.querySelector("img");
    if (!image) throw new Error("Avatar image was not created");

    shell.setAvatar(image, "");
    expect(image.getAttribute("src")).toBe("/images/blank-profile.PNG");

    shell.setAvatar(image, "/uploaded-avatar.png");
    expect(image.getAttribute("src")).toBe("/uploaded-avatar.png");
    image.dispatchEvent(new dom.window.Event("error"));
    expect(image.getAttribute("src")).toBe("/images/blank-profile.PNG");
    expect(image.hidden).toBe(false);
    image.dispatchEvent(new dom.window.Event("error"));
    expect(image.hidden).toBe(true);
    expect(image.onerror).toBeNull();

    dom.window.close();
  });

  it("builds the protected shared layout only with authorized links and the active route", async () => {
    const dom = new JSDOM(servicesSource);
    const restrictedAction = dom.window.document.createElement("a");
    restrictedAction.dataset.appPermission = "users.manage";
    dom.window.document.body.append(restrictedAction);
    const permissions = { "dashboard.view": false, "jobs.view": true, "users.manage": false };
    const context: {
      document: Document;
      window: {
        location: { pathname: string };
        AppApi: { tasks: () => Promise<{ ok: boolean; json: () => Promise<unknown> }> };
        AppAuth: { getCurrentUser: () => { firstName: string; lastName: string; role: string; avatar?: string | null } };
        AppShell?: AppShellApi;
      };
    } = {
      document: dom.window.document,
      window: {
        location: { pathname: "/services" },
        AppApi: {
          tasks: async () => ({
            ok: true,
            json: async () => ({ permissions }),
          }),
        },
        AppAuth: {
          getCurrentUser: () => ({ firstName: "Admin", lastName: "", role: "admin" }),
        },
      },
    };
    runInNewContext(appShellSource, context);

    await context.window.AppShell?.mount();

    const document = dom.window.document;
    expect(document.querySelector(".app-shell-sidebar")).not.toBeNull();
    expect(document.querySelector('[data-page-link="jobs"]')?.getAttribute("aria-current")).toBe("page");
    expect(document.querySelector('[data-page-link="dashboard"]')).not.toBeNull();
    expect(document.querySelector('[data-page-link="report"]')).toBeNull();
    expect(document.querySelector('[data-page-link="staff"]')).toBeNull();
    expect(restrictedAction.hidden).toBe(true);
    expect(document.querySelector(".app-shell-breadcrumbs a")?.getAttribute("href")).toBe("/install");
    expect(document.querySelector("#appShellTitle")?.textContent).toBe("งานทั้งหมด");
    const account = document.querySelector(".app-shell-account");
    const role = account?.querySelector("small");
    expect(account?.querySelector("strong")?.textContent).toBe("Admin");
    expect(account?.querySelector("strong")?.getAttribute("translate")).toBe("no");
    expect(account?.querySelector("strong")?.classList.contains("notranslate")).toBe(true);
    expect(account?.querySelector("img")?.getAttribute("src")).toBe("/images/blank-profile.PNG");
    expect(account?.querySelector(".app-shell-avatar-fallback")).toBeNull();
    expect(role?.textContent).toBe("Admin");
    expect(role?.getAttribute("translate")).toBe("no");
    expect(role?.classList.contains("notranslate")).toBe(true);
  });

  it("keeps the jobs navigation active on the work form with a route-aware breadcrumb", async () => {
    const dom = new JSDOM(workSource);
    const permissions = { "dashboard.view": true, "jobs.view": true };
    const context: {
      document: Document;
      window: {
        location: { pathname: string };
        AppApi: { tasks: () => Promise<{ ok: boolean; json: () => Promise<unknown> }> };
        AppAuth: { getCurrentUser: () => { firstName: string; lastName: string; role: string; avatar?: string | null } };
        AppShell?: AppShellApi;
      };
    } = {
      document: dom.window.document,
      window: {
        location: { pathname: "/install/new" },
        AppApi: {
          tasks: async () => ({
            ok: true,
            json: async () => ({ permissions }),
          }),
        },
        AppAuth: {
          getCurrentUser: () => ({ firstName: "Test", lastName: "User", role: "store" }),
        },
      },
    };
    runInNewContext(appShellSource, context);

    await context.window.AppShell?.mount();

    const document = dom.window.document;
    expect(document.querySelector('[data-page-link="jobs"]')?.getAttribute("aria-current")).toBe("page");
    expect(document.querySelector("#appShellTitle")?.textContent).toBe("เพิ่มงานใหม่");
    expect([...document.querySelectorAll(".app-shell-breadcrumbs a")].map(link => link.getAttribute("href")))
      .toEqual(["/install", "/services"]);
    expect(document.querySelector(".app-shell-skip-link")?.getAttribute("href")).toBe("#appPageContent");
  });

  it("renders dashboard data using the existing role-specific SO filters", () => {
    const dashboard = createDashboard();
    const tasks = [
      { id: "created", createdById: "store-user", status: "waiting", items: [] },
      {
        id: "unassigned",
        createdById: "other-user",
        status: "progress",
        items: [{ assignedUserId: null }],
      },
      {
        id: "assigned",
        createdById: "other-user",
        status: "done",
        items: [{ assignedUserId: "tech-user" }],
      },
    ];

    expect(dashboard.getDashboardTasks(tasks, { id: "store-user", role: "store" }))
      .toEqual([tasks[0]]);
    expect(dashboard.getDashboardTasks(tasks, { id: "head-user", role: "head_technician" }))
      .toEqual([tasks[1]]);
    expect(dashboard.getDashboardTasks(tasks, { id: "tech-user", role: "technician" }))
      .toEqual([tasks[2]]);
    expect(dashboard.getDashboardTasks(tasks, { id: "intern-user", role: "intern" }))
      .toEqual([]);
    expect(dashboard.getDashboardTasks(tasks, { id: "admin-user", role: "admin" }))
      .toEqual(tasks);
    expect(dashboard.getDashboardTasks(tasks, { id: "user-user", role: "user" }))
      .toEqual(tasks);
    expect(mainSource).toContain("if (!TaskStore.hasPermission('jobs.view'))");
    expect(mainSource).not.toContain("if (!TaskStore.hasPermission('dashboard.view'))");
  });
});
