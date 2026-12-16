import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  execute: vi.fn(),
  getConnection: vi.fn(),
  writeAuditLog: vi.fn(),
  cookieValues: {} as Record<string, string>,
  role: "intern",
  connection: {
    beginTransaction: vi.fn(),
    execute: vi.fn(),
    commit: vi.fn(),
    rollback: vi.fn(),
    release: vi.fn(),
  },
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  getDatabase: () => ({ execute: mocks.execute, getConnection: mocks.getConnection }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = mocks.cookieValues[name];
      return value === undefined ? undefined : { value };
    },
  }),
}));
vi.mock("@/lib/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));

import { POST as markOneRead } from "@/app/api/site-updates/[id]/read/route";
import { POST as markAllRead } from "@/app/api/site-updates/read-all/route";

const userId = "22222222-2222-4222-8222-222222222222";
const updateId = "33333333-3333-4333-8333-333333333333";
const csrfToken = "valid-csrf-token";

function csrfRequest(url: string) {
  return new Request(url, { method: "POST", headers: { "x-csrf-token": csrfToken } });
}

describe("Site update read markers Intern read-only policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.role = "intern";
    mocks.cookieValues = { csrf_token: csrfToken };
    mocks.getCurrentUser.mockImplementation(async () => ({ id: userId, role: mocks.role }));
    mocks.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT r.code AS role,COALESCE(rp.allowed,0) AS allowed")) {
        return [[{ role: mocks.role, allowed: 1, overrideAllowed: 1 }], []];
      }
      return [[], []];
    });
    mocks.getConnection.mockResolvedValue(mocks.connection);
    mocks.connection.execute.mockImplementation(async (query: string) => {
      if (query.includes("SELECT id FROM site_updates")) return [[{ id: updateId }], []];
      return [{ affectedRows: 1 }, []];
    });
    mocks.writeAuditLog.mockResolvedValue(undefined);
  });

  it.each([
    ["single update", () => markOneRead(csrfRequest("http://localhost/api/site-updates/id/read"), {
      params: Promise.resolve({ id: updateId }),
    })],
    ["all updates", () => markAllRead(csrfRequest("http://localhost/api/site-updates/read-all"))],
  ])("denies Intern from marking %s as read", async (_label, call) => {
    const response = await call();

    expect(response.status).toBe(403);
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });

  it.each([
    ["single update", () => markOneRead(csrfRequest("http://localhost/api/site-updates/id/read"), {
      params: Promise.resolve({ id: updateId }),
    })],
    ["all updates", () => markAllRead(csrfRequest("http://localhost/api/site-updates/read-all"))],
  ])("allows Admin to mark %s read through the real permission and CSRF checks", async (_label, call) => {
    mocks.role = "admin";

    const response = await call();

    expect(response.status).toBe(200);
    expect(mocks.execute).toHaveBeenCalledWith(
      expect.stringContaining("SELECT r.code AS role"),
      expect.any(Array),
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
    expect(mocks.writeAuditLog).toHaveBeenCalledOnce();
    if (_label === "single update") {
      expect(mocks.connection.execute).toHaveBeenCalledWith(
        expect.stringContaining("INSERT IGNORE INTO site_update_reads (id,user_id,update_id)"),
        [expect.any(String), userId, updateId],
      );
    } else {
      expect(mocks.connection.execute).toHaveBeenCalledWith(
        expect.stringContaining("SELECT UUID(),?,id"),
        [userId],
      );
    }
  });

  it("rejects Admin read markers when the real CSRF token does not match", async () => {
    mocks.role = "admin";
    const response = await markAllRead(new Request("http://localhost/api/site-updates/read-all", {
      method: "POST",
      headers: { "x-csrf-token": "wrong-token" },
    }));

    expect(response.status).toBe(403);
    expect(mocks.execute).toHaveBeenCalled();
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });
});
