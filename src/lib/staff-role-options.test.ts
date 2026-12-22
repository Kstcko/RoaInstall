import { readFileSync } from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

const staffPage = readFileSync(path.join(process.cwd(), "public", "Staff.html"), "utf8");

describe("Staff page role options", () => {
  const supportedRoles = [
    "admin",
    "store",
    "user",
    "head_technician",
    "technician",
    "intern",
  ];

  it("offers all six roles for filtering and permission management", () => {
    const document = new JSDOM(staffPage).window.document;
    const getRoleCodes = (selector: string) =>
      [...document.querySelectorAll<HTMLSelectElement>(selector)].flatMap((select) =>
        [...select.options].map((option) => option.value).filter(Boolean),
      );

    expect(getRoleCodes("#roleFilter")).toEqual(supportedRoles);
    expect(getRoleCodes("#permissionRole")).toEqual(supportedRoles);
  });

  it("offers Technician and Intern when creating an account without enabling Admin creation", () => {
    const document = new JSDOM(staffPage).window.document;
    const roleOptions = [
      ...document.querySelector<HTMLSelectElement>("#addEmployeeForm select[name='role']")!.options,
    ].map((option) => option.value);

    expect(roleOptions).toContain("technician");
    expect(roleOptions).toContain("intern");
    expect(roleOptions).not.toContain("admin");
  });

  it("requires matching new-account password fields between 8 and 16 characters", () => {
    const document = new JSDOM(staffPage).window.document;
    const form = document.getElementById("addEmployeeForm")!;
    const password = form.querySelector<HTMLInputElement>('input[name="password"]')!;
    const confirmation = form.querySelector<HTMLInputElement>('input[name="confirmPassword"]')!;

    for (const input of [password, confirmation]) {
      expect(input.getAttribute("minlength")).toBe("8");
      expect(input.getAttribute("maxlength")).toBe("16");
    }
    expect(confirmation.autocomplete).toBe("new-password");
  });
});
