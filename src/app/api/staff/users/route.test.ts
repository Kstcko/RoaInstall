import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  hashPassword: vi.fn(),
  execute: vi.fn(),
  getConnection: vi.fn(),
  writeAuditLog: vi.fn(),
  cookieValues: {} as Record<string, string>,
  createRoleCode: "technician",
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
vi.mock("@/lib/auth", () => ({
  getCurrentUser: mocks.getCurrentUser,
  hashPassword: mocks.hashPassword,
}));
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

function createRequest(includeCsrf = true, roleCode = mocks.createRoleCode, password = "AsecurePass12345") {
  return new Request("http://localhost/api/staff/users", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(includeCsrf ? { "x-csrf-token": csrfToken } : {}),
    },
    body: JSON.stringify({
      username: "new.worker",
      email: "worker@example.test",
      displayName: "New Worker",
      phone: "123456",
      password,
      role: roleCode,
    }),
  });
}

describe("/api/staff/users collection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.role = "admin";
    mocks.createRoleCode = "technician";
    mocks.cookieValues = { csrf_token: csrfToken };
    mocks.getCurrentUser.mockImplementation(async () => ({ id: actorId, role: mocks.role }));
    mocks.hashPassword.mockResolvedValue("hashed-password");
    mocks.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT r.code AS role,COALESCE(rp.allowed,0) AS allowed")) {
        return [[{ role: mocks.role, allowed: 1, overrideAllowed: 1 }], []];
      }
      if (query.includes("SELECT id FROM roles WHERE code=? AND is_active=1")) {
        return [[{ id: `${mocks.createRoleCode}-role-id` }], []];
      }
      if (query.includes("SELECT u.id,u.username,u.email")) {
        return [[
          { id: "active-user", active: 1, role: "technician", username: "active" },
          { id: "suspended-user", active: 0, suspendedAt: "2026-01-01", role: "user", username: "suspended" },
        ], []];
      }
      if (query.includes("SELECT code,name FROM roles")) {
        return [[
          { code: "admin", name: "Admin" },
          { code: "store", name: "Store" },
          { code: "user", name: "User" },
          { code: "head_technician", name: "Head Technician" },
          { code: "technician", name: "Technician" },
          { code: "intern", name: "Intern" },
        ], []];
      }
      if (query.includes("SELECT setting_value AS value FROM site_settings")) return [[{ value: "1" }], []];
      return [[], []];
    });
    mocks.getConnection.mockResolvedValue(mocks.connection);
    mocks.connection.execute.mockResolvedValue([{ affectedRows: 1 }, []]);
    mocks.writeAuditLog.mockResolvedValue(undefined);
  });

  it("lists active and suspended users but excludes soft-deleted and credential fields", async () => {
    const { GET } = await import("@/app/api/staff/users/route");

    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.users).toHaveLength(2);
    expect(body.users.map((user: { active: number }) => user.active)).toEqual([1, 0]);
    expect(body.users[1].suspendedAt).toBe("2026-01-01");
    expect(body.roles.map((role: { code: string }) => role.code)).toEqual([
      "admin", "store", "user", "head_technician", "technician", "intern",
    ]);
    expect(JSON.stringify(body)).not.toContain("password_hash");
    const query = mocks.execute.mock.calls.find(
      ([sql]) => typeof sql === "string" && sql.includes("SELECT u.id,u.username,u.email"),
    );
    expect(query?.[0]).toContain("u.deleted_at IS NULL");
    expect(query?.[0]).toContain("(u.is_active=1 AND u.suspended_at IS NULL) AS active");
    expect(query?.[0]).not.toContain("password_hash");
  });

  it("allows Admin to create a user with real permission and CSRF validation", async () => {
    const { POST } = await import("@/app/api/staff/users/route");

    const response = await POST(createRequest());

    expect(response.status).toBe(201);
    expect(mocks.execute).toHaveBeenCalledWith(
      expect.stringContaining("SELECT r.code AS role"),
      ["users.manage", actorId, "admin", "store", "user", "head_technician", "technician", "intern"],
    );
    expect(mocks.execute).toHaveBeenCalledWith(
      "SELECT id FROM roles WHERE code=? AND is_active=1 LIMIT 1",
      ["technician"],
    );
    expect(mocks.hashPassword).toHaveBeenCalledWith("AsecurePass12345");
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO users"),
      expect.arrayContaining(["new.worker", "worker@example.test", "New Worker", "123456", "hashed-password", "technician-role-id"]),
    );
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      mocks.connection, actorId, "user.created", "user", expect.any(String), { role: "technician" },
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
  });

  it.each([8, 12, 16])("allows Admin to create a user with a %i-character password", async length => {
    const { POST } = await import("@/app/api/staff/users/route");
    const password = "x".repeat(length);

    const response = await POST(createRequest(true, mocks.createRoleCode, password));

    expect(response.status).toBe(201);
    expect(mocks.hashPassword).toHaveBeenCalledWith(password);
  });

  it.each([7, 17])("rejects a %i-character new account password", async length => {
    const { POST } = await import("@/app/api/staff/users/route");

    const response = await POST(createRequest(true, mocks.createRoleCode, "x".repeat(length)));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "ตรวจสอบชื่อผู้ใช้ อีเมล ชื่อที่แสดง บทบาท และรหัสผ่าน 8–16 ตัวอักษร",
    });
    expect(mocks.hashPassword).not.toHaveBeenCalled();
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("allows Admin to create an Intern account by looking up its role code", async () => {
    mocks.createRoleCode = "intern";
    const { POST } = await import("@/app/api/staff/users/route");

    const request = new Request("http://localhost/api/staff/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
      body: JSON.stringify({
        username: "new.intern",
        email: "intern@example.test",
        displayName: "New Intern",
        password: "AsecurePass12345",
        role: "intern",
      }),
    });
    const response = await POST(request);

    expect(response.status).toBe(201);
    expect(mocks.execute).toHaveBeenCalledWith(
      "SELECT id FROM roles WHERE code=? AND is_active=1 LIMIT 1",
      ["intern"],
    );
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO users"),
      expect.arrayContaining(["new.intern", "intern@example.test", "New Intern", "hashed-password", "intern-role-id"]),
    );
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      mocks.connection, actorId, "user.created", "user", expect.any(String), { role: "intern" },
    );
  });

  it("denies Intern from creating users even when User Allow is projected", async () => {
    mocks.role = "intern";
    const { POST } = await import("@/app/api/staff/users/route");

    const response = await POST(createRequest());

    expect(response.status).toBe(403);
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it("rejects Admin creation when the real CSRF validator has no matching token", async () => {
    const { POST } = await import("@/app/api/staff/users/route");

    const response = await POST(createRequest(false));

    expect(response.status).toBe(403);
    expect(mocks.getConnection).not.toHaveBeenCalled();
    expect(mocks.connection.beginTransaction).not.toHaveBeenCalled();
  });
});
