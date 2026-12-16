import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const profileSource = readFileSync(new URL("../../public/js/profile.js", import.meta.url), "utf8");

type FakeEvent = { preventDefault?: () => void };
type FakeListener = (event: FakeEvent) => unknown;

class FakeElement {
  hidden = false;
  textContent = "";
  value = "";
  disabled = false;
  src = "";
  alt = "";
  files: unknown[] = [];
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

const makeUser = (displayName: string) => ({
  id: "user-1",
  username: "user1",
  email: "user@example.test",
  phone: "0800000000",
  displayName,
  firstName: displayName,
  lastName: "",
  role: "user",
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
  const context = {
    document,
    window: { location: { reload: vi.fn() } },
    AppAuth,
    AppApi: { users },
    AppDialogs,
    FileReader: class {},
  };
  runInNewContext(profileSource, context);

  return {
    elements,
    AppAuth,
    AppApi: context.AppApi,
    start: async () => {
      if (!start) throw new Error("Profile startup handler was not registered");
      await start({});
    },
  };
}

describe("Profile client session and form behavior", () => {
  it.each([null, makeUser("Cached Name")])("loads server profile with cache=%s", async (cachedUser) => {
    const serverUser = makeUser("Server Name");
    const profile = createProfile(async () => ({ user: serverUser }), undefined, cachedUser);

    await profile.start();

    expect(profile.AppAuth.getServerSession).toHaveBeenCalledOnce();
    expect(profile.AppAuth.getCurrentUser).not.toHaveBeenCalled();
    expect(profile.elements.get("profileName")?.textContent).toBe("Server Name");
    expect(profile.elements.get("profileImage")?.src).toBe("/avatar.png");
    expect(profile.AppAuth.setCurrentUser).toHaveBeenCalledWith(serverUser);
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
});
