import { readFileSync, readdirSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

const mainSource = readFileSync(new URL("../../public/js/main.js", import.meta.url), "utf8");
const taskDetailsSource = readFileSync(new URL("../../public/js/tasks/task-details-ui.js", import.meta.url), "utf8");
const itemProgressSource = readFileSync(new URL("../../public/js/tasks/item-progress-ui.js", import.meta.url), "utf8");
const loginCss = readFileSync(new URL("../../public/css/login.css", import.meta.url), "utf8");
const publicRoot = fileURLToPath(new URL("../../public/", import.meta.url));
function findHtmlFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return findHtmlFiles(path);
    return entry.isFile() && extname(entry.name).toLowerCase() === ".html" ? [path] : [];
  });
}

function assetReferences(html: string) {
  const document = new JSDOM(html).window.document;
  return Array.from(document.querySelectorAll("script[src], link[href]")).map((element) => {
    const reference = element.getAttribute("src") ?? element.getAttribute("href");
    if (!reference) throw new Error("HTML asset reference is missing");
    const url = new URL(reference, "https://roainstall.test");
    return { pathname: url.pathname, version: url.searchParams.get("v") };
  });
}

function scriptPaths(html: string) {
  return Array.from(new JSDOM(html).window.document.querySelectorAll<HTMLScriptElement>("script[src]"))
    .map((script) => new URL(script.src, "https://roainstall.test").pathname);
}

const htmlFiles = findHtmlFiles(publicRoot);
const htmlPages = new Map(
  htmlFiles.map((path) => [
    relative(publicRoot, path).split("\\").join("/"),
    readFileSync(path, "utf8"),
  ]),
);
const workPage = htmlPages.get("Work.html");

describe("SO form assignment fields", () => {
  it("keeps SO-level assignment controls hidden on initial create and available for edit mode", () => {
    if (!workPage) throw new Error("Work page was not found");
    expect(workPage).toMatch(/<fieldset id="jobAssignmentFields" class="work-section" hidden>/);
    expect(workPage).toContain('id="technicianId"');
    expect(workPage).toContain('id="assistantId"');
    expect(mainSource).toContain("if (!canAssign || !editId)");
  });
});

describe("UI asset references", () => {
  it("uses the current version for every changed UI asset referenced by public HTML", () => {
    const changedAssets = new Map([
      ["/css/login.css", "3"],
      ["/css/services.css", "20261224-2"],
      ["/css/staff.css", "20261222-3"],
      ["/js/api-compat.js", "20261224-4"],
      ["/js/core/app-shell.js", "20261222-4"],
      ["/js/core/dashboard.js", "20261222-3"],
      ["/js/main.js", "20261224-6"],
      ["/js/tasks/task-details-ui.js", "20261224-10"],
      ["/js/tasks/task-store.js", "20261224-3"],
      ["/js/tasks/item-progress-ui.js", "20261224-2"],
      ["/js/profile.js", "20261222-3"],
    ]);
    const expectedPageAssets: Record<string, string[]> = {
      "Login.html": ["/css/login.css"],
      "services.html": [
        "/css/services.css",
        "/js/core/app-shell.js",
        "/js/core/dashboard.js",
        "/js/api-compat.js",
        "/js/tasks/task-store.js",
        "/js/tasks/task-details-ui.js",
        "/js/tasks/item-progress-ui.js",
        "/js/main.js",
      ],
      "Staff.html": ["/css/staff.css", "/js/core/app-shell.js"],
      "Report.html": ["/js/core/app-shell.js"],
      "Work.html": ["/js/api-compat.js", "/js/core/app-shell.js", "/js/tasks/task-store.js", "/js/main.js"],
      "Profile.html": ["/js/core/app-shell.js", "/js/profile.js"],
    };
    const foundAssets = new Set<string>();

    for (const [page, html] of htmlPages) {
      for (const reference of assetReferences(html)) {
        if (!changedAssets.has(reference.pathname)) continue;
        foundAssets.add(reference.pathname);
        expect(reference.version, `${page}: ${reference.pathname}`)
          .toBe(changedAssets.get(reference.pathname));
      }
    }

    expect(foundAssets).toEqual(new Set(changedAssets.keys()));

    for (const [page, assets] of Object.entries(expectedPageAssets)) {
      const html = htmlPages.get(page);
      if (!html) throw new Error(`Required public page ${page} was not found`);
      const references = assetReferences(html);
      for (const pathname of assets) {
        const expectedVersion = changedAssets.get(pathname);
        expect(
          references.some((reference) =>
            reference.pathname === pathname && reference.version === expectedVersion,
          ),
          `${page}: expected ${pathname} at ${expectedVersion}`,
        ).toBe(true);
      }
    }
  });

  it("removes status re-authentication controls from the UI", () => {
    const services = htmlPages.get("services.html");
    if (!services) throw new Error("Services page was not found");
    expect(services).not.toMatch(/id="statusDialog"|statusReauthFields|statusUsername|statusPassword|ยืนยันชื่อผู้ใช้และรหัสผ่าน/);
    expect(mainSource).not.toMatch(/statusDialog|statusUsername|statusPassword|getStatusCredentials|reauthenticated/);
    expect(taskDetailsSource).not.toMatch(/statusReauth|statusUsername|statusPassword|reauthentication|getStatusCredentials/);
    expect(itemProgressSource).not.toMatch(/item-status-reauth|itemStatusUsername|itemStatusPassword|requiresReauth|elements\.username|elements\.password/);
  });

  it("uses the shared Report eligibility for Dashboard and Task Details", () => {
    expect(mainSource).toContain("window.TaskDetailsUI.canOpenReportForm(task, item, dashboardUser)");
    expect(mainSource).toContain("window.TaskDetailsUI.renderSoReportAction(task, canOpenReportForm)");
    expect(mainSource).toMatch(/window\.TaskDetailsUI\.setup\(\{[\s\S]*?canOpenReportForm,/);
    const reportEligibility = taskDetailsSource.match(
      /const canOpenReportForm = \(task, item, user\) => \{([\s\S]*?)\n  \};/,
    )?.[1];
    expect(reportEligibility).toContain("item.status !== 'done'");
    expect(reportEligibility).not.toContain("task.status");
  });

  it("applies one shared, responsive input style to the Login identifier and password", () => {
    const login = htmlPages.get("Login.html");
    if (!login) throw new Error("Login page was not found");
    const document = new JSDOM(login).window.document;
    const fields = [document.querySelector("#email"), document.querySelector("#password")];
    const inputRule = loginCss.match(/([^{}]+)\{([^{}]+)\}/g)?.find(rule =>
      rule.includes('.a-field input[type="text"]') && rule.includes('.a-field input[type="password"]')
    );

    expect(fields.every(Boolean)).toBe(true);
    expect(inputRule).toBeDefined();
    expect(inputRule).toContain("min-height: 48px");
    expect(inputRule).toContain("border-radius: 12px");
    expect(inputRule).toContain("border: 1px solid #d0d5dd");
    expect(loginCss).toContain(".a-field input::placeholder");
    expect(loginCss).toContain(".a-field input:focus");
    expect(loginCss).toContain("@media (max-width: 480px)");
  });

  it("preserves AppShell, Dashboard, and Main loading order without adding Main to Report", () => {
    const services = htmlPages.get("services.html");
    const work = htmlPages.get("Work.html");
    const report = htmlPages.get("Report.html");
    const profile = htmlPages.get("Profile.html");
    const staff = htmlPages.get("Staff.html");
    if (!services || !work || !report || !profile || !staff) {
      throw new Error("A required public HTML page was not found");
    }

    const servicesScripts = scriptPaths(services);
    expect(servicesScripts.indexOf("/js/core/app-shell.js"))
      .toBeLessThan(servicesScripts.indexOf("/js/core/dashboard.js"));
    expect(servicesScripts.indexOf("/js/core/dashboard.js"))
      .toBeLessThan(servicesScripts.indexOf("/js/main.js"));
    expect(scriptPaths(work).indexOf("/js/core/app-shell.js"))
      .toBeLessThan(scriptPaths(work).indexOf("/js/main.js"));
    expect(scriptPaths(profile).indexOf("/js/core/app-shell.js"))
      .toBeLessThan(scriptPaths(profile).indexOf("/js/profile.js"));
    expect(scriptPaths(staff).indexOf("/js/core/app-shell.js"))
      .toBeLessThan(scriptPaths(staff).indexOf("/js/staff.js"));
    expect(scriptPaths(report)).toContain("/js/install-report.js");
    expect(scriptPaths(report)).not.toContain("/js/main.js");
  });
});

describe("Main account avatar", () => {
  it("uses the AppShell DOM-only fallback and never assigns an external default", () => {
    expect(mainSource).not.toContain("pravatar.cc");
    expect(mainSource).toContain("AppShell.setAvatar(accountImage, user.avatar)");
    expect(mainSource).not.toContain("accountImage.src =");
    expect(mainSource.indexOf("await AppShell.mount()"))
      .toBeLessThan(mainSource.indexOf("setupAccount();"));
  });

  it("translates standalone minutes without altering Admin or other account names", () => {
    const context = { document: { addEventListener: vi.fn() } };
    runInNewContext(mainSource, context);

    expect(runInNewContext(
      `translateUiValue("Admin and Administrator: 5 min read, 10 min", {
        "min read": "นาทีในการอ่าน",
        "min": "นาที"
      })`,
      context,
    )).toBe("Admin and Administrator: 5 นาทีในการอ่าน, 10 นาที");
  });
});

function summarize(results: { taskId: string; ok: boolean; error?: string }[]) {
  const context = { document: { addEventListener: vi.fn() }, results };
  runInNewContext(mainSource, context);
  return runInNewContext("buildBulkUpdateSummary(results)", context);
}

describe("Bulk Update UI summary", () => {
  it("reports all-success results as success", () => {
    expect(summarize([
      { taskId: "SO-001", ok: true },
      { taskId: "SO-002", ok: true },
    ])).toEqual({
      message: "บันทึกสำเร็จทั้งหมด: 2 งาน",
      title: "บันทึกเรียบร้อย",
      tone: "primary",
    });
  });

  it("reports partial failures without an all-success message and identifies each SO", () => {
    const summary = summarize([
      { taskId: "SO-001", ok: true },
      { taskId: "SO-002", ok: false, error: "Rejected" },
      { taskId: "SO-003", ok: false, error: "Unavailable" },
    ]);

    expect(summary).toEqual({
      message: "บันทึกบางส่วนสำเร็จ: 1 งานสำเร็จ, 2 งานล้มเหลว\nรายการที่ล้มเหลว:\nSO-002: Rejected\nSO-003: Unavailable",
      title: "บันทึกบางส่วน",
      tone: "warning",
    });
    expect(summary.message).not.toContain("บันทึกสำเร็จทั้งหมด");
  });

  it("reports all-failure results as failed, not partially successful", () => {
    expect(summarize([
      { taskId: "SO-001", ok: false, error: "Rejected" },
    ])).toMatchObject({
      message: "บันทึกไม่สำเร็จ: 0 งานสำเร็จ, 1 งานล้มเหลว\nรายการที่ล้มเหลว:\nSO-001: Rejected",
      title: "บันทึกไม่สำเร็จ",
      tone: "danger",
    });
  });
});
