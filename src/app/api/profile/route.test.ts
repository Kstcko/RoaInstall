import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getDatabase: vi.fn(),
  connection: {
    beginTransaction: vi.fn(),
    execute: vi.fn(),
    commit: vi.fn(),
    rollback: vi.fn(),
    release: vi.fn(),
  },
  destroySession: vi.fn(),
  hashPassword: vi.fn(),
  verifyPassword: vi.fn(),
  writeAuditLog: vi.fn(),
  validateCsrfToken: vi.fn(),
  getRateLimitKey: vi.fn(),
  runRateLimitedAttemptInTransaction: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  destroySession: mocks.destroySession,
  getCurrentUser: mocks.getCurrentUser,
  hashPassword: mocks.hashPassword,
  verifyPassword: mocks.verifyPassword,
}));
vi.mock("@/lib/db", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/lib/audit", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/csrf", () => ({ validateCsrfToken: mocks.validateCsrfToken }));
vi.mock("@/lib/rate-limit", () => ({
  getRateLimitKey: mocks.getRateLimitKey,
  runRateLimitedAttemptInTransaction: mocks.runRateLimitedAttemptInTransaction,
}));

const userId = "22222222-2222-4222-8222-222222222222";

describe("/api/profile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role: "user" });
    mocks.getDatabase.mockReturnValue({
      getConnection: vi.fn(async () => mocks.connection),
    });
    mocks.connection.execute.mockResolvedValue([[
      { passwordHash: "old-hash", email: "person@example.test", phone: null },
    ], []]);
    mocks.destroySession.mockResolvedValue(undefined);
    mocks.hashPassword.mockResolvedValue("new-hash");
    mocks.verifyPassword.mockResolvedValue(true);
    mocks.writeAuditLog.mockResolvedValue(undefined);
    mocks.validateCsrfToken.mockResolvedValue(true);
    mocks.getRateLimitKey.mockReturnValue("profile-password:test");
    mocks.runRateLimitedAttemptInTransaction.mockImplementation(
      async (_connection, _limits, authenticate) => {
        const value = await authenticate(mocks.connection);
        return value === null ? { status: "invalid" } : { status: "success", value };
      },
    );
  });

  it.each([8, 12, 16])("allows a password-only update with a %i-character new password", async length => {
    const { PATCH } = await import("@/app/api/profile/route");
    const newPassword = "x".repeat(length);
    const response = await PATCH(new Request("http://localhost/api/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword: "old-password", newPassword }),
    }));

    expect(response.status).toBe(200);
    expect(mocks.hashPassword).toHaveBeenCalledWith(newPassword);
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE users SET password_hash=? WHERE id=?"),
      ["new-hash", userId],
    );
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
    expect(mocks.destroySession).toHaveBeenCalledOnce();
    expect(mocks.runRateLimitedAttemptInTransaction).toHaveBeenCalledWith(
      mocks.connection,
      [{
        key: "profile-password:test",
        maxAttempts: 5,
        scope: "email",
        bucketScope: "account",
      }],
      expect.any(Function),
      { emailAttempted: "profile-password:test" },
      "profile_password_failed",
    );
  });

  it.each([7, 17])("rejects a %i-character new password before database access", async length => {
    const { PATCH } = await import("@/app/api/profile/route");
    const response = await PATCH(new Request("http://localhost/api/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword: "old-password", newPassword: "x".repeat(length) }),
    }));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "กรุณาตรวจสอบชื่อที่แสดงและรหัสผ่านใหม่ต้องมีความยาว 8–16 ตัวอักษร",
    });
    expect(mocks.getDatabase).not.toHaveBeenCalled();
    expect(mocks.hashPassword).not.toHaveBeenCalled();
  });

  it("does not cap an existing current password at the new-password limit", async () => {
    const { PATCH } = await import("@/app/api/profile/route");
    const currentPassword = "x".repeat(20);
    const response = await PATCH(new Request("http://localhost/api/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword, newPassword: "newpass8" }),
    }));

    expect(response.status).toBe(200);
    expect(mocks.verifyPassword).toHaveBeenCalledWith(currentPassword, "old-hash");
  });

  it("allows contact changes after verifying the current password without changing the password", async () => {
    const { PATCH } = await import("@/app/api/profile/route");
    const response = await PATCH(new Request("http://localhost/api/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "updated@example.test",
        phone: "555-0100",
        currentPassword: "old-password",
      }),
    }));

    expect(response.status).toBe(200);
    expect(mocks.verifyPassword).toHaveBeenCalledWith("old-password", "old-hash");
    expect(mocks.hashPassword).not.toHaveBeenCalled();
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      "UPDATE users SET email=?,email_verified_at=NULL,phone=? WHERE id=?",
      ["updated@example.test", "555-0100", userId],
    );
    expect(mocks.destroySession).not.toHaveBeenCalled();
  });

  it("requires the current password before changing contact details", async () => {
    const { PATCH } = await import("@/app/api/profile/route");
    const response = await PATCH(new Request("http://localhost/api/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "updated@example.test" }),
    }));

    expect(response.status).toBe(400);
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });

  it("denies Intern profile mutations before opening a database transaction", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role: "intern" });
    const { PATCH, PUT } = await import("@/app/api/profile/route");

    const patchResponse = await PATCH(new Request("http://localhost/api/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ displayName: "Changed Name" }),
    }));
    const putResponse = await PUT(new Request("http://localhost/api/profile", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ displayName: "Changed Name" }),
    }));

    expect(patchResponse.status).toBe(403);
    expect(putResponse.status).toBe(403);
    expect(mocks.connection.beginTransaction).not.toHaveBeenCalled();
    expect(mocks.validateCsrfToken).not.toHaveBeenCalled();
  });

  it("commits an invalid current-password attempt so its rate-limit history is retained", async () => {
    mocks.verifyPassword.mockResolvedValue(false);
    const { PATCH } = await import("@/app/api/profile/route");
    const response = await PATCH(new Request("http://localhost/api/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword: "wrong-password", newPassword: "new-password-123" }),
    }));

    expect(response.status).toBe(401);
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
    expect(mocks.connection.rollback).not.toHaveBeenCalled();
    expect(mocks.connection.execute).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE users SET password_hash"),
      expect.anything(),
    );
  });

  it("rolls back profile changes when the account rate limit is reached", async () => {
    mocks.runRateLimitedAttemptInTransaction.mockResolvedValueOnce({
      status: "limited",
      limitKeys: ["profile-password:test"],
    });
    const { PATCH } = await import("@/app/api/profile/route");
    const response = await PATCH(new Request("http://localhost/api/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword: "old-password", newPassword: "new-password-123" }),
    }));

    expect(response.status).toBe(429);
    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
  });
});
