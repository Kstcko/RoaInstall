import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

const staffPage = readFileSync(new URL("../../public/Staff.html", import.meta.url), "utf8");
const staffSource = readFileSync(new URL("../../public/js/staff.js", import.meta.url), "utf8");

async function createHarness() {
  const dom = new JSDOM(staffPage, { url: "http://localhost/Staff.html" });
  const users = vi.fn(async (action: string) => {
    const body = action === "listUsers"
      ? { users: [] }
      : action === "listRolePermissions"
        ? { permissions: { admin: {} } }
        : { message: "created" };
    return new Response(JSON.stringify(body), { status: 200 });
  });
  const startup = new Promise<void>(resolve => {
    dom.window.document.addEventListener("DOMContentLoaded", () => resolve(), { once: true });
  });

  runInNewContext(staffSource, {
    AppApi: { users },
    AppAuth: {
      getCurrentUser: () => ({ userId: "admin-1", role: "admin" }),
      logout: vi.fn(),
      requireProtectedPage: async () => true,
    },
    AppDialogs: { confirm: async () => true },
    AppShell: { mount: async () => {}, showError: vi.fn() },
    FormData: dom.window.FormData,
    SiteUpdates: {},
    document: dom.window.document,
    window: dom.window,
  });

  await startup;
  await vi.waitFor(() => {
    expect(users.mock.calls.map(([action]) => action))
      .toEqual(expect.arrayContaining(["listUsers", "listRolePermissions"]));
  });
  return { dom, users };
}

function setFormPasswords(dom: JSDOM, password: string, confirmation: string) {
  const form = dom.window.document.getElementById("addEmployeeForm") as HTMLFormElement;
  const values: Record<string, string> = {
    firstName: "Test",
    lastName: "User",
    username: "test.user",
    email: "test@example.test",
    role: "user",
    password,
    confirmPassword: confirmation,
  };
  for (const [name, value] of Object.entries(values)) {
    const field = form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement;
    field.value = value;
  }
  form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
}

describe("Staff new-account password form", () => {
  it.each([7, 17])("rejects a %i-character password in the client", async length => {
    const { dom, users } = await createHarness();
    setFormPasswords(dom, "x".repeat(length), "x".repeat(length));

    expect(dom.window.document.getElementById("addEmployeeError")?.textContent)
      .toBe("รหัสผ่านต้องมีความยาว 8–16 ตัวอักษร");
    expect(users.mock.calls.some(([action]) => action === "createEmployee")).toBe(false);
    dom.window.close();
  });

  it("rejects mismatched password confirmation before calling the API", async () => {
    const { dom, users } = await createHarness();
    setFormPasswords(dom, "password8", "password9");

    expect(dom.window.document.getElementById("addEmployeeError")?.textContent)
      .toBe("รหัสผ่านทั้งสองช่องไม่ตรงกัน");
    expect(users.mock.calls.some(([action]) => action === "createEmployee")).toBe(false);
    dom.window.close();
  });

  it.each([8, 12, 16])("sends a matching %i-character password without truncation", async length => {
    const { dom, users } = await createHarness();
    const password = "x".repeat(length);
    setFormPasswords(dom, password, password);

    await vi.waitFor(() => {
      expect(users).toHaveBeenCalledWith(
        "createEmployee",
        expect.objectContaining({ password }),
      );
    });
    dom.window.close();
  });
});
