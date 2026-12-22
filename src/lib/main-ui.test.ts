import { readFileSync, readdirSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

const mainSource = readFileSync(new URL("../../public/js/main.js", import.meta.url), "utf8");
const publicRoot = fileURLToPath(new URL("../../public/", import.meta.url));
const releaseAssetVersion = "20261222-3";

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
      ["/css/services.css", releaseAssetVersion],
      ["/css/staff.css", releaseAssetVersion],
      ["/js/core/app-shell.js", releaseAssetVersion],
      ["/js/core/dashboard.js", releaseAssetVersion],
      ["/js/main.js", releaseAssetVersion],
      ["/js/profile.js", releaseAssetVersion],
    ]);
    const expectedPageAssets: Record<string, string[]> = {
      "services.html": [
        "/css/services.css",
        "/js/core/app-shell.js",
        "/js/core/dashboard.js",
        "/js/main.js",
      ],
      "Staff.html": ["/css/staff.css", "/js/core/app-shell.js"],
      "Report.html": ["/js/core/app-shell.js"],
      "Work.html": ["/js/core/app-shell.js", "/js/main.js"],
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
        expect(
          references.some((reference) =>
            reference.pathname === pathname && reference.version === releaseAssetVersion,
          ),
          `${page}: expected ${pathname} at ${releaseAssetVersion}`,
        ).toBe(true);
      }
    }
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
