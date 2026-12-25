import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const reportSource = readFileSync(
  new URL("../../public/js/install-report.js", import.meta.url),
  "utf8",
);

type FakeListener = (event: { preventDefault?: () => void }) => unknown;

class FakeElement {
  hidden = false;
  textContent = "";
  value = "";
  disabled = false;
  listeners = new Map<string, FakeListener>();
  children: unknown[] = [];

  addEventListener(type: string, listener: FakeListener) {
    this.listeners.set(type, listener);
  }

  replaceChildren(...children: unknown[]) {
    this.children = children;
  }

  add() {}

  reportValidity() {
    return true;
  }

  async trigger(type: string, event: { preventDefault?: () => void } = {}) {
    await this.listeners.get(type)?.(event);
  }
}

const elementIds = [
  "installReportForm",
  "reportTask",
  "reportTaskDetails",
  "assignedTechnician",
  "formUrl",
  "reportFormMessage",
  "submitReport",
  "reportSuccess",
  "reportSuccessMessage",
  "reportConfirmSection",
  "confirmReport",
  "reportConfirmMessage",
  "responseReference",
  "reportSessions",
];

function createReport(role: string, search = "") {
  const elements = new Map(elementIds.map(id => [id, new FakeElement()]));
  let start: FakeListener | undefined;
  const document = {
    addEventListener: (type: string, listener: FakeListener) => {
      if (type === "DOMContentLoaded") start = listener;
    },
    getElementById: (id: string) => elements.get(id),
  };
  const installReports = vi.fn(async (action: string) => {
    if (action === "eligible") {
      return new Response(JSON.stringify({
        items: [{
          id: "11111111-1111-4111-8111-111111111111",
          jobId: "22222222-2222-4222-8222-222222222222",
          jobNumber: "SO-001",
          jobName: "Install",
          serialNumber: "SN-001",
          itemName: "PC",
          technician: "Head Tech",
        }],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (action === "list") {
      return new Response(JSON.stringify({ reports: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ itemId: "item-1" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  const context = {
    document,
    window: { open: vi.fn(() => null), location: { search } },
    URLSearchParams,
    Option: class {},
    AppAuth: {
      requireProtectedPage: vi.fn(async () => true),
      getServerSession: vi.fn(async () => ({ user: { role } })),
    },
    AppApi: { installReports },
    AppShell: { mount: vi.fn(async () => {}), showError: vi.fn() },
  };
  runInNewContext(reportSource, context);

  return {
    elements,
    installReports,
    start: async () => {
      if (!start) throw new Error("Report startup handler was not registered");
      await start({});
    },
  };
}

describe("Install Report client role behavior", () => {
  it("preselects the S/N supplied by an SO details link", async () => {
    const itemId = "11111111-1111-4111-8111-111111111111";
    const report = createReport("technician", `?itemId=${itemId}`);

    await report.start();

    expect(report.elements.get("reportTask")?.value).toBe(itemId);
    expect(report.elements.get("installReportForm")?.hidden).toBe(false);
  });

  it("lets Intern open and confirm a Report from the existing Report page", async () => {
    const report = createReport("intern");

    await report.start();

    expect(report.elements.get("installReportForm")?.hidden).toBe(false);
    expect(report.elements.get("submitReport")?.disabled).toBe(false);
    expect(report.installReports).toHaveBeenCalledWith("eligible", {});
    expect(report.installReports).toHaveBeenCalledWith("list", {});

    await report.elements.get("installReportForm")?.trigger("submit", { preventDefault: vi.fn() });
    expect(report.installReports).toHaveBeenCalledWith("open", {
      itemId: "",
      formUrl: "",
    });
    expect(report.elements.get("confirmReport")?.hidden).toBe(false);

    const responseReference = report.elements.get("responseReference");
    if (!responseReference) throw new Error("Missing response reference input");
    responseReference.value = "response-123";
    await report.elements.get("confirmReport")?.trigger("click");

    expect(report.installReports).toHaveBeenCalledWith("confirm", {
      itemId: "item-1",
      responseReference: "response-123",
    });
  });

  it.each(["head_technician", "technician", "intern"])(
    "keeps Report submission visible for allowed role %s",
    async role => {
      const report = createReport(role);
      await report.start();

      expect(report.elements.get("installReportForm")?.hidden).toBe(false);
      expect(report.elements.get("submitReport")?.disabled).toBe(false);
    },
  );

  it.each(["admin", "store", "user"])("hides Report submission for unauthorized role %s", async role => {
    const report = createReport(role);
    await report.start();
    expect(report.elements.get("installReportForm")?.hidden).toBe(true);
  });
});
