import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sessionMocks = vi.hoisted(() => ({
  execute: vi.fn(),
  cookieValues: {} as Record<string, string>,
  setCookie: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  getDatabase: () => ({ execute: sessionMocks.execute }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = sessionMocks.cookieValues[name];
      return value === undefined ? undefined : { value };
    },
    set: (name: string, value: string) => {
      sessionMocks.cookieValues[name] = value;
      sessionMocks.setCookie(name, value);
    },
  }),
}));

const userId = "22222222-2222-4222-8222-222222222222";

describe("GET /api/auth/session", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionMocks.cookieValues = {};
    sessionMocks.execute.mockReset().mockImplementation(async (query: string) => {
      if (query.includes("FROM auth_sessions s")) {
        return [[{
          id: userId,
          username: "worker",
          email: "worker@example.test",
          phone: null,
          displayName: "Worker",
          avatar: null,
          avatarStyle: null,
          role: "technician",
        }], []];
      }
      if (query.includes("LEFT JOIN permissions p ON TRUE")) {
        return [[{ role: "technician", code: "jobs.view", allowed: 1, overrideAllowed: null }], []];
      }
      return [[], []];
    });
  });

  it("returns no user without a session cookie and creates a CSRF cookie", async () => {
    const { GET } = await import("@/app/api/auth/session/route");

    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user: null, permissions: [] });
    expect(sessionMocks.execute).not.toHaveBeenCalled();
    expect(sessionMocks.setCookie).toHaveBeenCalledWith("csrf_token", expect.any(String));
  });

  it("validates the session token and loads permissions for only its user", async () => {
    const rawToken = "session-cookie-token";
    sessionMocks.cookieValues.roainstall_session = rawToken;
    sessionMocks.cookieValues.csrf_token = "csrf-cookie-token";
    const { GET } = await import("@/app/api/auth/session/route");

    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.user).toMatchObject({ id: userId, role: "technician", displayName: "Worker" });
    expect(body.permissions).toContain("jobs.view");
    const sessionQuery = sessionMocks.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("FROM auth_sessions s"),
    );
    expect(sessionQuery?.[0]).toContain("s.revoked_at IS NULL");
    expect(sessionQuery?.[0]).toContain("s.expires_at>UTC_TIMESTAMP(3)");
    expect(sessionQuery?.[0]).toContain("u.suspended_at IS NULL");
    expect(sessionQuery?.[0]).toContain("u.deleted_at IS NULL");
    expect(sessionQuery?.[1]).toEqual([createHash("sha256").update(rawToken).digest("hex")]);
    const permissionsQuery = sessionMocks.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("LEFT JOIN permissions p ON TRUE"),
    );
    expect(permissionsQuery?.[1]?.[0]).toBe(userId);
  });

  it.each(["expired", "revoked", "suspended or deleted"])(
    "rejects a session the database marks as %s",
    async () => {
      sessionMocks.cookieValues.roainstall_session = "invalid-session";
      sessionMocks.cookieValues.csrf_token = "csrf-cookie-token";
      sessionMocks.execute.mockResolvedValueOnce([[], []]);
      const { GET } = await import("@/app/api/auth/session/route");

      const response = await GET();

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ user: null, permissions: [] });
      expect(sessionMocks.execute).toHaveBeenCalledTimes(1);
      const [query] = sessionMocks.execute.mock.calls[0] as [string];
      expect(query).toContain("s.revoked_at IS NULL");
      expect(query).toContain("s.expires_at>UTC_TIMESTAMP(3)");
      expect(query).toContain("u.is_active=1");
      expect(query).toContain("u.suspended_at IS NULL");
      expect(query).toContain("u.deleted_at IS NULL");
      expect(query).toContain("r.is_active=1");
    },
  );
});
