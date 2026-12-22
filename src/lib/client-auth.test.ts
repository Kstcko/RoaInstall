import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const authSource = readFileSync(new URL("../../public/js/core/auth.js", import.meta.url), "utf8");

function createAuth(pathname: string, search = "", sessionUser: unknown = null) {
  const replace = vi.fn();
  const writes: unknown[] = [];
  const removeSession = vi.fn();
  const remove = vi.fn();
  const fetch = vi.fn(async (): Promise<{
    status: number;
    ok: boolean;
    json: () => Promise<Record<string, unknown>>;
  }> => ({
    status: 200,
    ok: true,
    json: async () => ({ user: sessionUser }),
  }));
  const context = {
    window: {
      location: { pathname, search, hash: "#section", origin: "https://app.example.test", replace },
    },
    document: {
      getElementById: () => null,
      createElement: () => ({ setAttribute: vi.fn() }),
      body: { prepend: vi.fn() },
    },
    AppStorage: {
      readSession: () => null,
      read: () => null,
      writeSession: (...args: unknown[]) => writes.push(args),
      write: (...args: unknown[]) => writes.push(args),
      removeSession,
      remove,
    },
    fetch,
    URL,
    URLSearchParams,
    encodeURIComponent,
    Set,
    Error,
  };
  const vmContext = createContext(context);
  runInContext(authSource, vmContext);
  return { vmContext, replace, writes, fetch, removeSession, remove };
}

describe("client authentication routing", () => {
  it("exposes authentication helpers on window for the shared App Shell", () => {
    const auth = createAuth("/install");

    expect(runInContext("window.AppAuth.getCurrentUser()", auth.vmContext)).toBeNull();
  });

  it("checks the server session on rewritten protected paths", async () => {
    const auth = createAuth("/install/new", "?filter=waiting");
    const allowed = await runInContext("AppAuth.requireProtectedPage()", auth.vmContext);

    expect(allowed).toBe(false);
    expect(auth.replace).toHaveBeenCalledWith(
      "/login?returnTo=%2Finstall%2Fnew%3Ffilter%3Dwaiting%23section",
    );
  });

  it("restores a valid server session for protected pages", async () => {
    const auth = createAuth("/report", "", { id: "user-1", email: "user@example.test" });
    const allowed = await runInContext("AppAuth.requireProtectedPage()", auth.vmContext);

    expect(allowed).toBe(true);
    expect(auth.writes).toContainEqual(["install_current_user", expect.objectContaining({ userId: "user-1" })]);
  });

  it("uses the server session even when browser cache is empty", async () => {
    const auth = createAuth("/profile", "", { id: "server-user", email: "server@example.test" });
    const session = await runInContext("AppAuth.getServerSession()", auth.vmContext);

    expect(session.user.id).toBe("server-user");
    expect(auth.fetch).toHaveBeenCalledOnce();
    expect(auth.fetch).toHaveBeenCalledWith("/api/auth/session", { credentials: "same-origin" });
  });

  it("clears cached identity and reports HTTP 401 distinctly", async () => {
    const auth = createAuth("/profile");
    auth.fetch.mockResolvedValueOnce({
      status: 401,
      ok: false,
      json: async () => ({ error: "unauthorized" }),
    });

    await expect(runInContext("AppAuth.getServerSession()", auth.vmContext)).rejects.toMatchObject({ status: 401 });
    expect(auth.removeSession).toHaveBeenCalledOnce();
    expect(auth.remove).toHaveBeenCalledTimes(2);
  });

  it("does not clear cached identity when the session request has a network error", async () => {
    const auth = createAuth("/profile");
    auth.fetch.mockRejectedValueOnce(new TypeError("network unavailable"));

    await expect(runInContext("AppAuth.getServerSession()", auth.vmContext)).rejects.toThrow("network unavailable");
    expect(auth.removeSession).not.toHaveBeenCalled();
    expect(auth.remove).not.toHaveBeenCalled();
  });

  it("rejects external post-login destinations", () => {
    const auth = createAuth("/login", "?returnTo=https%3A%2F%2Fevil.example");

    expect(runInContext("AppAuth.getLoginDestination()", auth.vmContext)).toBe("/install");
  });

  it("uses the role-aware Dashboard as the default after successful login", () => {
    const auth = createAuth("/login");

    expect(runInContext("AppAuth.getLoginDestination()", auth.vmContext)).toBe("/install");
  });

  it("preserves a protected return destination after login", () => {
    const auth = createAuth("/login", "?returnTo=%2Finstall%3Ffilter%3Dwaiting");

    expect(runInContext("AppAuth.getLoginDestination()", auth.vmContext)).toBe("/install?filter=waiting");
  });

  it("does not protect the root route from its Login rewrite", async () => {
    const auth = createAuth("/");
    const allowed = await runInContext("AppAuth.requireProtectedPage()", auth.vmContext);

    expect(allowed).toBe(true);
    expect(auth.fetch).not.toHaveBeenCalled();
    expect(auth.replace).not.toHaveBeenCalled();
  });
});
