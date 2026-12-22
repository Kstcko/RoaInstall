import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

const profileSource = readFileSync(new URL("../../public/js/profile.js", import.meta.url), "utf8");
const appShellSource = readFileSync(new URL("../../public/js/core/app-shell.js", import.meta.url), "utf8");
const profilePage = readFileSync(new URL("../../public/Profile.html", import.meta.url), "utf8");
const passwordLengthError = "รหัสผ่านต้องมีความยาว 8–16 ตัวอักษร";
const defaultProfileAvatar = "/images/blank-profile.PNG";

type FakeEvent = { preventDefault?: () => void; target?: FakeElement };
type FakeListener = (event: FakeEvent) => unknown;
type FakeImageFile = { type: string; size: number };

type AppShellApi = {
  getRoleLabel: (role: string) => string;
  setAvatar: (image: FakeElement, avatarUrl?: string | null) => void;
};

class FakeElement {
  hidden = false;
  textContent = "";
  value = "";
  disabled = false;
  src = "";
  alt = "";
  onerror: (() => void) | null = null;
  files: FakeImageFile[] = [];
  focus = vi.fn();
  listeners = new Map<string, FakeListener>();
  classList = { add: vi.fn(), remove: vi.fn() };

  addEventListener(type: string, listener: FakeListener) {
    this.listeners.set(type, listener);
  }

  reportValidity() {
    return true;
  }

  reset() {}

  trigger(type: string, event: FakeEvent = {}) {
    return this.listeners.get(type)?.(event);
  }
}

class FakeFileReader {
  result: string | null = null;
  pending: Promise<unknown> = Promise.resolve();
  listeners = new Map<string, FakeListener>();

  addEventListener(type: string, listener: FakeListener) {
    this.listeners.set(type, listener);
  }

  readAsDataURL() {
    this.result = "data:image/png;base64,bmV3";
    this.pending = Promise.resolve(this.listeners.get("load")?.({}));
  }
}

const elementIds = [
  "profileInfo",
  "profileMessage",
  "loginButton",
  "logoutButton",
  "profileForm",
  "profilePasswordForm",
  "editProfileButton",
  "profilePhotoControl",
  "profileImageInput",
  "staffManagementLink",
  "profileName",
  "profileEmail",
  "profilePhone",
  "profileRole",
  "profileImage",
  "displayNameInput",
  "emailInput",
  "phoneInput",
  "currentProfilePasswordInput",
  "cancelProfileButton",
  "saveProfileButton",
  "currentPasswordInput",
  "newPasswordInput",
  "confirmPasswordInput",
  "changePasswordButton",
];

const makeUser = (displayName: string, role = "user") => ({
  id: "user-1",
  username: "user1",
  email: "user@example.test",
  phone: "0800000000",
  displayName,
  firstName: displayName,
  lastName: "",
  role,
  avatar: "/avatar.png",
  avatarStyle: "circle",
});

function createProfile(
  getServerSession: () => Promise<{ user: ReturnType<typeof makeUser> | null }>,
  users: (action: string, data?: Record<string, unknown>) => Promise<Response> =
    vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })),
  cachedUser: ReturnType<typeof makeUser> | null = null,
) {
  const elements = new Map(elementIds.map((id) => [id, new FakeElement()]));
  const fileReaders: FakeFileReader[] = [];
  class TestFileReader extends FakeFileReader {
    constructor() {
      super();
      fileReaders.push(this);
    }
  }
  let start: FakeListener | undefined;
  const document = {
    addEventListener: (type: string, listener: FakeListener) => {
      if (type === "DOMContentLoaded") start = listener;
    },
    getElementById: (id: string) => elements.get(id),
  };
  const AppAuth = {
    getCurrentUser: vi.fn(() => cachedUser),
    getServerSession: vi.fn(getServerSession),
    setCurrentUser: vi.fn(),
    logout: vi.fn(),
  };
  const AppDialogs = { confirm: vi.fn(async () => true), alert: vi.fn(async () => {}) };
  const shellContext: { window: { AppShell?: AppShellApi } } = { window: {} };
  runInNewContext(appShellSource, shellContext);
  const shell = shellContext.window.AppShell;
  if (!shell) throw new Error("App shell module was not initialized");
  const AppShell = {
    mount: vi.fn(async () => {}),
    showError: vi.fn(),
    getRoleLabel: shell.getRoleLabel,
    setAvatar: shell.setAvatar,
  };
  const context = {
    document,
    window: { location: { reload: vi.fn() } },
    AppAuth,
    AppApi: { users },
    AppDialogs,
    AppShell,
    FileReader: TestFileReader,
  };
  runInNewContext(profileSource, context);

  return {
    elements,
    AppAuth,
    AppApi: context.AppApi,
    fileReaders,
    start: async () => {
      if (!start) throw new Error("Profile startup handler was not registered");
      await start({});
    },
  };
}

describe("Profile client session and form behavior", () => {
  it("sets matching password bounds on the new and confirmation fields", () => {
    const document = new JSDOM(profilePage).window.document;

    for (const id of ["newPasswordInput", "confirmPasswordInput"]) {
      const input = document.getElementById(id)!;
      expect(input.getAttribute("minlength")).toBe("8");
      expect(input.getAttribute("maxlength")).toBe("16");
    }
    expect(document.querySelector("label[for='newPasswordInput']")?.textContent)
      .toContain("8–16 ตัวอักษร");
    expect(document.getElementById("profileRole")?.getAttribute("translate")).toBe("no");
    expect(document.getElementById("profileRole")?.classList.contains("notranslate")).toBe(true);
    expect(document.getElementById("profileImage")?.getAttribute("src")).toBe(defaultProfileAvatar);
    expect(profilePage).not.toContain("pravatar.cc");
    expect(profileSource).not.toContain("pravatar.cc");
  });

  it("hides every Profile mutation action for Intern while keeping read-only data visible", async () => {
    const intern = makeUser("Intern Name", "intern");
    const profile = createProfile(async () => ({ user: intern }));

    await profile.start();

    expect(profile.elements.get("profileInfo")?.hidden).toBe(false);
    expect(profile.elements.get("profileName")?.textContent).toBe("Intern Name");
    expect(profile.elements.get("editProfileButton")?.hidden).toBe(true);
    expect(profile.elements.get("profilePhotoControl")?.hidden).toBe(true);
    expect(profile.elements.get("profileImageInput")?.hidden).toBe(true);
    expect(profile.elements.get("profilePasswordForm")?.hidden).toBe(true);
  });

  it("keeps Profile mutation actions visible for non-Intern roles", async () => {
    for (const role of ["admin", "store", "head_technician", "technician", "user"]) {
      const profile = createProfile(async () => ({ user: makeUser(`${role} Name`, role) }));

      await profile.start();

      expect(profile.elements.get("editProfileButton")?.hidden).toBe(false);
      expect(profile.elements.get("profilePhotoControl")?.hidden).toBe(false);
      expect(profile.elements.get("profileImageInput")?.hidden).toBe(false);
      expect(profile.elements.get("profilePasswordForm")?.hidden).toBe(false);
    }
  });

  it("uses the shared Admin label without replacing the account name", async () => {
    const profile = createProfile(async () => ({ user: makeUser("Admin Display Name", "admin") }));

    await profile.start();

    expect(profile.elements.get("profileName")?.textContent).toBe("Admin Display Name");
    expect(profile.elements.get("profileRole")?.textContent).toBe("Admin");
  });

  it("does not submit Profile mutations for Intern", async () => {
    const users = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const profile = createProfile(
      async () => ({ user: makeUser("Intern Name", "intern") }),
      users,
    );

    await profile.start();
    await profile.elements.get("profileForm")?.trigger("submit", { preventDefault: vi.fn() });
    await profile.elements.get("profilePasswordForm")?.trigger("submit", { preventDefault: vi.fn() });

    expect(users).not.toHaveBeenCalled();
  });

  it.each([null, makeUser("Cached Name")])("loads server profile with cache=%s", async (cachedUser) => {
    const serverUser = makeUser("Server Name");
    const profile = createProfile(async () => ({ user: serverUser }), undefined, cachedUser);

    await profile.start();

    expect(profile.AppAuth.getServerSession).toHaveBeenCalledOnce();
    expect(profile.AppAuth.getCurrentUser).not.toHaveBeenCalled();
    expect(profile.elements.get("profileName")?.textContent).toBe("Server Name");
    expect(profile.elements.get("profileImage")?.src).toBe("/avatar.png");
    expect(serverUser.avatar).toBe("/avatar.png");
    expect(profile.AppAuth.setCurrentUser).toHaveBeenCalledWith(serverUser);
  });

  it("uses the default avatar only in the UI when the user has no avatar", async () => {
    const user = makeUser("No Avatar");
    user.avatar = "";
    const users = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const profile = createProfile(async () => ({ user }), users);

    await profile.start();

    expect(profile.elements.get("profileImage")?.src).toBe(defaultProfileAvatar);
    expect(user.avatar).toBe("");
    expect(profile.AppAuth.setCurrentUser).toHaveBeenCalledWith(user);
    expect(users).not.toHaveBeenCalled();
  });

  it("falls back visually when a saved avatar fails to load without changing its URL", async () => {
    const user = makeUser("Saved Avatar");
    const users = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const profile = createProfile(async () => ({ user }), users);

    await profile.start();

    const image = profile.elements.get("profileImage");
    expect(image?.src).toBe("/avatar.png");
    image?.onerror?.();
    expect(image?.src).toBe(defaultProfileAvatar);
    expect(user.avatar).toBe("/avatar.png");
    expect(profile.AppAuth.setCurrentUser).toHaveBeenCalledWith(user);
    expect(users).not.toHaveBeenCalled();
  });

  it("shows the API-returned avatar after a successful upload without uploading the default", async () => {
    const originalUser = makeUser("Existing Avatar");
    const uploadedUser = { ...makeUser("Existing Avatar"), avatar: "/new-avatar.png" };
    const users = vi.fn(async (action: string) => new Response(JSON.stringify(
      action === "updateAvatar"
        ? { user: uploadedUser, message: "updated" }
        : { ok: true },
    ), { status: 200 }));
    const profile = createProfile(async () => ({ user: originalUser }), users);

    await profile.start();
    const input = profile.elements.get("profileImageInput");
    if (!input) throw new Error("Profile image input was not found");
    input.files = [{ type: "image/png", size: 100 }];
    await input.trigger("change", { target: input });
    await profile.fileReaders[0]?.pending;

    expect(users).toHaveBeenCalledWith("updateAvatar", { avatar: "data:image/png;base64,bmV3" });
    expect(profile.elements.get("profileImage")?.src).toBe("/new-avatar.png");
    expect(uploadedUser.avatar).toBe("/new-avatar.png");
    expect(profile.AppAuth.setCurrentUser).toHaveBeenLastCalledWith(uploadedUser);

    const reloadedProfile = createProfile(async () => ({ user: uploadedUser }));
    await reloadedProfile.start();
    expect(reloadedProfile.elements.get("profileImage")?.src).toBe("/new-avatar.png");
  });

  it("shows signed-out state for an HTTP 401 session response", async () => {
    const unauthorized = Object.assign(new Error("unauthorized"), { status: 401 });
    const profile = createProfile(async () => {
      throw unauthorized;
    });

    await profile.start();

    expect(profile.AppAuth.logout).toHaveBeenCalledOnce();
    expect(profile.elements.get("profileInfo")?.hidden).toBe(true);
    expect(profile.elements.get("loginButton")?.hidden).toBe(false);
  });

  it("keeps network errors distinct from an expired session", async () => {
    const profile = createProfile(async () => {
      throw new TypeError("network unavailable");
    });

    await profile.start();

    expect(profile.AppAuth.logout).not.toHaveBeenCalled();
    expect(profile.elements.get("loginButton")?.hidden).toBe(true);
    expect(profile.elements.get("profileMessage")?.textContent).toContain("เครือข่าย");
  });

  it("submits and displays an updated Display Name", async () => {
    const serverUser = makeUser("Old Name");
    const updatedUser = makeUser("New Name");
    const users = vi.fn(async (action: string) => new Response(JSON.stringify(
      action === "updateProfile"
        ? { user: updatedUser, message: "saved" }
        : { ok: true },
    ), { status: 200 }));
    const profile = createProfile(async () => ({ user: serverUser }), users);
    await profile.start();

    profile.elements.get("editProfileButton")?.trigger("click");
    const input = profile.elements.get("displayNameInput");
    if (!input) throw new Error("Display Name input was not found");
    input.value = "New Name";
    await profile.elements.get("profileForm")?.trigger("submit", { preventDefault: vi.fn() });

    expect(users).toHaveBeenCalledWith("updateProfile", {
      displayName: "New Name",
      email: "user@example.test",
      phone: "0800000000",
      currentPassword: "",
    });
    expect(profile.elements.get("profileName")?.textContent).toBe("New Name");
  });

  it("shows Profile API errors without treating them as session expiry", async () => {
    const users = vi.fn(async () => new Response(JSON.stringify({ error: "profile API unavailable" }), { status: 503 }));
    const profile = createProfile(async () => ({ user: makeUser("Server Name") }), users);
    await profile.start();

    profile.elements.get("editProfileButton")?.trigger("click");
    const input = profile.elements.get("displayNameInput");
    if (!input) throw new Error("Display Name input was not found");
    input.value = "New Name";
    await profile.elements.get("profileForm")?.trigger("submit", { preventDefault: vi.fn() });

    expect(profile.elements.get("profileMessage")?.textContent).toBe("profile API unavailable");
    expect(profile.AppAuth.logout).not.toHaveBeenCalled();
  });

  it.each([7, 17])("rejects a %i-character new password in the client", async length => {
    const users = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const profile = createProfile(async () => ({ user: makeUser("Server Name") }), users);
    await profile.start();

    profile.elements.get("currentPasswordInput")!.value = "legacy-password-over-16";
    profile.elements.get("newPasswordInput")!.value = "x".repeat(length);
    profile.elements.get("confirmPasswordInput")!.value = "x".repeat(length);
    await profile.elements.get("profilePasswordForm")?.trigger("submit", { preventDefault: vi.fn() });

    expect(profile.elements.get("profileMessage")?.textContent).toBe(passwordLengthError);
    expect(users).not.toHaveBeenCalled();
  });

  it.each([8, 12, 16])("submits a %i-character password with a legacy current password", async length => {
    const users = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const profile = createProfile(async () => ({ user: makeUser("Server Name") }), users);
    await profile.start();
    const currentPassword = "legacy-password-over-16";
    const newPassword = "x".repeat(length);

    profile.elements.get("currentPasswordInput")!.value = currentPassword;
    profile.elements.get("newPasswordInput")!.value = newPassword;
    profile.elements.get("confirmPasswordInput")!.value = newPassword;
    await profile.elements.get("profilePasswordForm")?.trigger("submit", { preventDefault: vi.fn() });

    expect(users).toHaveBeenCalledWith("changePassword", { currentPassword, newPassword });
  });

  it("rejects mismatched password confirmation in the client", async () => {
    const users = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const profile = createProfile(async () => ({ user: makeUser("Server Name") }), users);
    await profile.start();

    profile.elements.get("currentPasswordInput")!.value = "current-password";
    profile.elements.get("newPasswordInput")!.value = "password8";
    profile.elements.get("confirmPasswordInput")!.value = "password9";
    await profile.elements.get("profilePasswordForm")?.trigger("submit", { preventDefault: vi.fn() });

    expect(profile.elements.get("profileMessage")?.textContent)
      .toBe("รหัสผ่านใหม่และการยืนยันไม่ตรงกัน");
    expect(users).not.toHaveBeenCalled();
  });
});
