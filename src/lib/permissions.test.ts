import { describe, it, expect, vi } from "vitest";

// ไม่ต้องเชื่อมฐานข้อมูลจริงในชุดนี้
vi.mock("@/lib/db", () => ({ getDatabase: vi.fn() }));

import { canAssignSupervisor } from "@/lib/permissions";

describe("canAssignSupervisor", () => {
  it("อนุญาตเฉพาะ head_technician เท่านั้น", () => {
    expect(canAssignSupervisor("head_technician")).toBe(true);
  });

  it("ห้าม admin, store, user และค่าว่าง มอบหมายหัวหน้าช่าง", () => {
    expect(canAssignSupervisor("admin")).toBe(false);
    expect(canAssignSupervisor("store")).toBe(false);
    expect(canAssignSupervisor("user")).toBe(false);
    expect(canAssignSupervisor("")).toBe(false);
    expect(canAssignSupervisor("unknown")).toBe(false);
  });
});