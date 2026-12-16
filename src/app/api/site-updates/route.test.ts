import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  execute: vi.fn(),
  getConnection: vi.fn(),
  connection: {
    beginTransaction: vi.fn(),
    execute: vi.fn(),
    commit: vi.fn(),
    rollback: vi.fn(),
    release: vi.fn(),
  },
  cookieValues: {} as Record<string, string>,
  writeAuditLog: vi.fn(),
  role: "admin",
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db", () => ({
  getDatabase: () => ({ execute: mocks.execute, getConnection: mocks.getConnection }),
}));
vi.mock("@/lib/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = mocks.cookieValues[name];
      return value === undefined ? undefined : { value };
    },
  }),
}));

const userId = "22222222-2222-4222-8222-222222222222";
const csrfToken = "valid-csrf-token";

function request(body: Record<string, unknown>, includeCsrf = true) {
  return new Request("http://localhost/api/site-updates", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(includeCsrf ? { "x-csrf-token": csrfToken } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe("/api/site-updates CRUD and pending visibility", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.role = "admin";
    mocks.cookieValues = { csrf_token: csrfToken };
    mocks.getCurrentUser.mockImplementation(async () => ({ id: userId, role: mocks.role }));
    mocks.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT r.code AS role,COALESCE(rp.allowed,0) AS allowed")) {
        return [[{ role: mocks.role, allowed: 1, overrideAllowed: 1 }], []];
      }
      if (query.includes("COUNT(*) AS unread")) return [[{ unread: 2 }], []];
      if (query.includes("FROM site_updates u JOIN users a")) {
        return [[{ id: "published-update", title: "Notice", isRead: 0 }], []];
      }
      if (query.includes("FROM site_updates") && query.includes("is_published=0")) {
        return [[{ id: "pending-update", title: "Draft" }], []];
      }
      return [[], []];
    });
    mocks.getConnection.mockResolvedValue(mocks.connection);
    mocks.connection.execute.mockResolvedValue([{ affectedRows: 1 }, []]);
    mocks.writeAuditLog.mockResolvedValue(undefined);
  });

  it("returns an empty public response to an unauthenticated reader", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    const { GET } = await import("@/app/api/site-updates/route");

    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ updates: [] });
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("allows Intern to read only published updates and their own read markers", async () => {
    mocks.role = "intern";
    const { GET } = await import("@/app/api/site-updates/route");

    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.updates).toEqual([{ id: "published-update", title: "Notice", isRead: 0 }]);
    expect(body.unreadCount).toBe(2);
    const readsQuery = mocks.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("FROM site_updates u JOIN users a"),
    );
    expect(readsQuery?.[0]).toContain("u.is_published=1 AND u.deleted_at IS NULL");
    expect(readsQuery?.[0]).toContain("r.user_id=?");
    expect(readsQuery?.[1]).toEqual([userId]);
    const countQuery = mocks.execute.mock.calls.find(
      ([query]) => typeof query === "string" && query.includes("COUNT(*) AS unread"),
    );
    expect(countQuery?.[1]).toEqual([userId]);
  });

  it("allows Admin to publish an update with CSRF, permission, transaction, and audit", async () => {
    const { POST } = await import("@/app/api/site-updates/route");

    const response = await POST(request({
      title: "Maintenance",
      content: "Scheduled maintenance notice",
      updateType: "maintenance",
    }));

    expect(response.status).toBe(201);
    expect(mocks.execute).toHaveBeenCalledWith(
      expect.stringContaining("SELECT r.code AS role"),
      ["users.manage", userId, "admin", "store", "user", "head_technician", "technician", "intern"],
    );
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO site_updates"),
      expect.arrayContaining(["Maintenance", "Scheduled maintenance notice", "maintenance", userId, userId]),
    );
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      mocks.connection, userId, "site_update.published", "site_update", expect.any(String),
      { updateType: "maintenance" },
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it("denies Intern mutations before permission override or CSRF can authorize them", async () => {
    mocks.role = "intern";
    const { POST } = await import("@/app/api/site-updates/route");

    const response = await POST(request({ title: "Notice", content: "Text" }));

    expect(response.status).toBe(403);
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("rejects publishing when the real CSRF validator finds no matching token", async () => {
    const { POST } = await import("@/app/api/site-updates/route");

    const response = await POST(request({ title: "Notice", content: "Text" }, false));

    expect(response.status).toBe(403);
    expect(mocks.connection.beginTransaction).not.toHaveBeenCalled();
  });

  it("returns unpublished, non-deleted updates only to Admin", async () => {
    const { GET } = await import("@/app/api/site-updates/pending/route");

    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ updates: [{ id: "pending-update", title: "Draft" }] });
    const query = mocks.execute.mock.calls.find(
      ([sql]) => typeof sql === "string" && sql.includes("is_published=0"),
    );
    expect(query?.[0]).toContain("deleted_at IS NULL");
    expect(query?.[0]).not.toContain("SELECT *");
  });

  it("denies non-Admin access to pending updates even when a grant and User Allow are present", async () => {
    mocks.role = "head_technician";
    const { GET } = await import("@/app/api/site-updates/pending/route");

    const response = await GET();

    expect(response.status).toBe(403);
    expect(mocks.execute).not.toHaveBeenCalled();
  });
});
