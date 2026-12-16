import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  execute: vi.fn(),
  getConnection: vi.fn(),
  writeAuditLog: vi.fn(),
  cookieValues: {} as Record<string, string>,
  role: "admin",
  connection: {
    beginTransaction: vi.fn(),
    execute: vi.fn(),
    commit: vi.fn(),
    rollback: vi.fn(),
    release: vi.fn(),
  },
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

const actorId = "22222222-2222-4222-8222-222222222222";
const csrfToken = "valid-csrf-token";

function request(visible: boolean, includeCsrf = true) {
  return new Request("http://localhost/api/staff/users/visibility", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(includeCsrf ? { "x-csrf-token": csrfToken } : {}),
    },
    body: JSON.stringify({ visible }),
  });
}

describe("POST /api/staff/users/visibility", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.role = "admin";
    mocks.cookieValues = { csrf_token: csrfToken };
    mocks.getCurrentUser.mockImplementation(async () => ({ id: actorId, role: mocks.role }));
    mocks.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT r.code AS role,COALESCE(rp.allowed,0) AS allowed")) {
        return [[{ role: mocks.role, allowed: 1, overrideAllowed: 1 }], []];
      }
      return [[], []];
    });
    mocks.getConnection.mockResolvedValue(mocks.connection);
    mocks.connection.execute.mockResolvedValue([{ affectedRows: 1 }, []]);
    mocks.writeAuditLog.mockResolvedValue(undefined);
  });

  it("allows Admin to change the global visibility setting with transaction and audit", async () => {
    const { POST } = await import("@/app/api/staff/users/visibility/route");

    const response = await POST(request(true));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, developerVisibleToAdmins: true });
    expect(mocks.execute).toHaveBeenCalledWith(
      expect.stringContaining("SELECT r.code AS role"),
      ["users.manage", actorId, "admin", "store", "user", "head_technician", "technician", "intern"],
    );
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("SELECT id,setting_value AS oldValue FROM site_settings"),
      ["developer_visible_to_admins"],
    );
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO site_settings (id,setting_key,setting_value,description,updated_by)"),
      [expect.any(String), "developer_visible_to_admins", "1", "แสดงข้อมูลผู้พัฒนาแก่ผู้ดูแลระบบ", actorId],
    );
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO site_setting_logs"),
      [expect.any(String), expect.any(String), "developer_visible_to_admins", null, "1", actorId],
    );
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      mocks.connection, actorId, "developer_visibility.changed", "setting",
      "developer_visible_to_admins", { visible: true },
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it.each(["head_technician", "intern"])(
    "does not allow %s to use the setting to access another user's visibility",
    async (role) => {
      mocks.role = role;
      const { POST } = await import("@/app/api/staff/users/visibility/route");

      const response = await POST(request(true));

      expect(response.status).toBe(403);
      expect(mocks.execute).not.toHaveBeenCalled();
      expect(mocks.getConnection).not.toHaveBeenCalled();
      expect(mocks.connection.execute).not.toHaveBeenCalled();
    },
  );

  it("rejects requests without a matching CSRF token", async () => {
    const { POST } = await import("@/app/api/staff/users/visibility/route");

    const response = await POST(request(true, false));

    expect(response.status).toBe(403);
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });
});
