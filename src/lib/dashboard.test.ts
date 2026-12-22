import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

type DashboardApi = {
  getNavigation: (role: string, permissions: Record<string, boolean>) => Record<string, boolean>;
  applyPageMode: (document: Document, pathname: string) => string;
  getStatusOptions: (status: unknown) => string;
  matchesTaskFilter: (
    task: Record<string, unknown>,
    filter: string,
    user: { id: string },
  ) => boolean;
  renderStatusChart: (
    container: HTMLElement,
    tasks: Record<string, unknown>[],
  ) => { total: number; counts: Record<string, number> } | null;
  renderStatusChartError: (container: HTMLElement, message: string) => void;
};

type AppShellApi = {
  getNavigation: (permissions: Record<string, boolean>) => { key: string; path: string }[];
  mount: () => Promise<void>;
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

async function loadMainDashboard(
  taskResult: Record<string, unknown>[] | Error | Promise<Record<string, unknown>[]>,
  role = "user",
) {
  const dom = new JSDOM(`
    <table><tbody id="taskList"></tbody></table>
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
  const permissions = { "dashboard.view": true, "jobs.view": true };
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
  const context = {
    window: dom.window,
    document: dom.window.document,
    NodeFilter: dom.window.NodeFilter,
    AppAuth: appAuth,
    AppShell: appShell,
    TaskStore: taskStore,
    AppDialogs: { alert: () => undefined },
    SiteUpdates: { getAll: async () => ({ unreadCount: 0, updates: [] }) },
  };

  runInNewContext(dashboardSource, { window: dom.window });
  runInNewContext(taskDetailsSource, {
    window: dom.window,
    document: dom.window.document,
    TaskStore: taskStore,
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
    expect(document.querySelectorAll(".s-stat")).toHaveLength(0);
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
    const headers = [...document.querySelectorAll("#activeTasksView .s-table thead th")]
      .map(header => header.textContent?.trim());
    expect(headers).toEqual([
      "เลขที่งาน (SO Number)",
      "วันที่สร้าง (Created Date)",
      "จัดส่ง (Delivery Date)",
      "สถานะ (Status)",
    ]);

    const dom = await loadMainDashboard([{
      id: "job-1",
      taskId: "SO-001",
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
    const row = dom.window.document.querySelector<HTMLTableRowElement>("[data-task-row]");
    expect(row?.cells).toHaveLength(4);
    expect(row?.textContent).toContain("SO-001");
    expect(row?.textContent).toContain("2026-01-01");
    expect(row?.textContent).toContain("2026-01-10");
    expect(row?.textContent).not.toContain("Requester details");
    expect(row?.textContent).not.toContain("Work description");
    expect(row?.textContent).not.toContain("SN-001");

    row?.cells[1].click();
    expect(dom.window.document.getElementById("taskDetailsDialog")?.hidden).toBe(false);
    expect(dom.window.document.getElementById("taskDetailsContent")?.textContent)
      .toContain("Requester details");
    expect(dom.window.document.getElementById("taskDetailsContent")?.textContent)
      .toContain("SN-001");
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
      expect(details?.querySelector('a[href="/report?itemId=item-report"]')).not.toBeNull();
      expect(Boolean(details?.querySelector('a[href^="https://forms.office.com"]')))
        .toBe(["admin", "head_technician", "technician"].includes(role));
    },
  );

  it("withholds the external Forms action until both the SO and S/N are done", async () => {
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

  it("provides only the next valid SO status transition", () => {
    const dashboard = createDashboard();

    expect(mainSource).toContain("dashboardApi?.getStatusOptions(currentStatus)");
    expect(mainSource).not.toContain("statusOrder");
    expect(dashboard.getStatusOptions("waiting"))
      .toBe('<option value="progress" selected>กำลังดำเนินการ</option>');
    expect(dashboard.getStatusOptions("progress"))
      .toBe('<option value="done" selected>เสร็จแล้ว</option>');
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
      "dashboard.view": true,
      "jobs.view": true,
      "users.manage": false,
    }).map(({ key, path }) => [key, path])).toEqual([
      ["dashboard", "/install"],
      ["jobs", "/services"],
      ["profile", "/profile"],
    ]);
    expect(appShellSource).toContain("report: { title: 'รายงาน', path: '/report' }");
    expect(appShellSource).toContain("pathname === '/report' || pathname === '/Report.html'");
    expect(shell.getNavigation({}).map(({ key }) => key)).toEqual(["profile"]);
    expect(shell.getNavigation({ "users.manage": true }).map(({ key }) => key))
      .toEqual(["staff", "profile"]);
  });

  it("builds the protected shared layout only with authorized links and the active route", async () => {
    const dom = new JSDOM(servicesSource);
    const restrictedAction = dom.window.document.createElement("a");
    restrictedAction.dataset.appPermission = "users.manage";
    dom.window.document.body.append(restrictedAction);
    const permissions = { "dashboard.view": true, "jobs.view": true, "users.manage": false };
    const context: {
      document: Document;
      window: {
        location: { pathname: string };
        AppApi: { tasks: () => Promise<{ ok: boolean; json: () => Promise<unknown> }> };
        AppAuth: { getCurrentUser: () => { firstName: string; lastName: string; role: string } };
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
          getCurrentUser: () => ({ firstName: "Test", lastName: "User", role: "user" }),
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
  });

  it("keeps the jobs navigation active on the work form with a route-aware breadcrumb", async () => {
    const dom = new JSDOM(workSource);
    const permissions = { "dashboard.view": true, "jobs.view": true };
    const context: {
      document: Document;
      window: {
        location: { pathname: string };
        AppApi: { tasks: () => Promise<{ ok: boolean; json: () => Promise<unknown> }> };
        AppAuth: { getCurrentUser: () => { firstName: string; lastName: string; role: string } };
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
});
