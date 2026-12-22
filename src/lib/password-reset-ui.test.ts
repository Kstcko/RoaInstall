import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

const pageSource = readFileSync(new URL("../../public/ResetPassword.html", import.meta.url), "utf8");
const scriptSource = readFileSync(new URL("../../public/js/password-reset.js", import.meta.url), "utf8");
const token = "A".repeat(43);
const lengthError = "รหัสผ่านต้องมีความยาว 8–16 ตัวอักษร";

type ApiResponse = {
  ok: boolean;
  json: () => Promise<{ ok?: boolean; error?: string; message?: string }>;
};

function createHarness(response: ApiResponse = {
  ok: true,
  json: async () => ({ ok: true }),
}) {
  const dom = new JSDOM(pageSource, {
    url: `http://localhost/ResetPassword.html?token=${token}`,
  });
  const users = vi.fn(async () => response);
  const locationReplace = vi.fn();
  const document = {
    addEventListener: (_type: string, callback: () => void) => callback(),
    getElementById: (id: string) => dom.window.document.getElementById(id),
  };

  runInNewContext(scriptSource, {
    AppApi: { users },
    URLSearchParams,
    document,
    window: { location: { search: `?token=${token}`, replace: locationReplace } },
  });

  return { dom, users, locationReplace };
}

function setPasswords(dom: JSDOM, password: string, confirmation = password) {
  (dom.window.document.getElementById("newPassword") as HTMLInputElement).value = password;
  (dom.window.document.getElementById("confirmPassword") as HTMLInputElement).value = confirmation;
}

function submit(dom: JSDOM) {
  const form = dom.window.document.getElementById("resetPasswordForm")!;
  form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
}

function messageText(dom: JSDOM) {
  return dom.window.document.getElementById("resetPasswordMessage")!.textContent;
}

describe("Password reset form", () => {
  it("matches the API password length in both fields and the help text", () => {
    const { dom } = createHarness();

    for (const id of ["newPassword", "confirmPassword"]) {
      const input = dom.window.document.getElementById(id)!;
      expect(input.getAttribute("minlength")).toBe("8");
      expect(input.getAttribute("maxlength")).toBe("16");
    }
    expect(dom.window.document.querySelector(".a-sub")?.textContent)
      .toBe(lengthError);
  });

  it.each([7, 17])("rejects a %i-character password before calling the API", length => {
    const { dom, users } = createHarness();
    setPasswords(dom, "a".repeat(length));

    submit(dom);

    expect(users).not.toHaveBeenCalled();
    expect(messageText(dom)).toBe(lengthError);
    expect(dom.window.document.getElementById("resetPasswordMessage")?.classList.contains("show"))
      .toBe(true);
  });

  it.each([8, 12, 16])("submits a %i-character password", async length => {
    const { dom, users, locationReplace } = createHarness();
    const password = "a".repeat(length);
    setPasswords(dom, password);

    submit(dom);

    await vi.waitFor(() => expect(locationReplace).toHaveBeenCalledWith("Login.html?passwordReset=success"));
    expect(users).toHaveBeenCalledWith("resetPassword", { token, password });
  });

  it("shows a confirmation mismatch without calling the API", () => {
    const { dom, users } = createHarness();
    setPasswords(dom, "a".repeat(12), "b".repeat(12));

    submit(dom);

    expect(users).not.toHaveBeenCalled();
    expect(messageText(dom)).toBe("รหัสผ่านทั้งสองช่องไม่ตรงกัน");
    expect(dom.window.document.getElementById("resetPasswordMessage")?.classList.contains("show"))
      .toBe(true);
  });

  it("displays the API validation error and re-enables submit", async () => {
    const { dom } = createHarness({
      ok: false,
      json: async () => ({ error: "API validation error" }),
    });
    setPasswords(dom, "a".repeat(12));

    submit(dom);

    await vi.waitFor(() => expect(messageText(dom)).toBe("API validation error"));
    expect((dom.window.document.querySelector('[type="submit"]') as HTMLButtonElement).disabled)
      .toBe(false);
  });

  it("accepts the 43-character URL-safe token format issued by the API", () => {
    const { dom } = createHarness();

    expect((dom.window.document.querySelector('[type="submit"]') as HTMLButtonElement).disabled)
      .toBe(false);
  });
});
