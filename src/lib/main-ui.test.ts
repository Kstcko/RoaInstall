import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const mainSource = readFileSync(new URL("../../public/js/main.js", import.meta.url), "utf8");
const workPage = readFileSync(new URL("../../public/Work.html", import.meta.url), "utf8");

describe("SO form assignment fields", () => {
  it("keeps SO-level assignment controls hidden on initial create and available for edit mode", () => {
    expect(workPage).toMatch(/<fieldset id="jobAssignmentFields" class="work-section" hidden>/);
    expect(workPage).toContain('id="technicianId"');
    expect(workPage).toContain('id="assistantId"');
    expect(mainSource).toContain("if (!canAssign || !editId)");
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
