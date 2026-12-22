import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockExecute = vi.fn();
const mockConnection = {
  beginTransaction: vi.fn(),
  execute: mockExecute,
  commit: vi.fn(),
  rollback: vi.fn(),
  release: vi.fn(),
};
const mockGetDatabase = vi.fn(() => ({
  getConnection: vi.fn(() => mockConnection),
}));

vi.mock("@/lib/db", () => ({
  getDatabase: mockGetDatabase,
}));

vi.mock("@/lib/auth", () => ({
  hashPassword: vi.fn(async () => "new-password-hash"),
}));

vi.mock("@/lib/audit", () => ({
  writeAuditLog: vi.fn(async () => {}),
}));

vi.mock("@/lib/csrf", () => ({
  validateCsrfToken: vi.fn(async () => true),
}));

describe("POST /api/auth/password-reset/confirm", () => {
  const token = "A".repeat(43);
  const tokenHash = createHash("sha256").update(token).digest("hex");

  beforeEach(() => {
    vi.clearAllMocks();
    mockExecute.mockReset().mockResolvedValue([[], []]);
    mockGetDatabase.mockClear();
  });

  async function postToken(value = token, password = "AsecurePass12345") {
    const { POST } = await import("@/app/api/auth/password-reset/confirm/route");
    return POST(new Request("http://localhost/api/auth/password-reset/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: value, password }),
    }));
  }

  it.each([7, 17])("rejects a %i-character reset password before database access", async length => {
    const response = await postToken(token, "x".repeat(length));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "รหัสผ่านต้องมีความยาว 8–16 ตัวอักษร" });
    expect(mockGetDatabase).not.toHaveBeenCalled();
  });

  it.each([8, 12, 16])("accepts a %i-character reset password", async length => {
    mockExecute.mockResolvedValueOnce([[{ userId: "user-1" }], []]);

    const response = await postToken(token, "x".repeat(length));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(mockConnection.commit).toHaveBeenCalledOnce();
  });

  it.each(["expired", "already-used"])("rejects a %s reset token", async () => {
    const response = await postToken();

    expect(response.status).toBe(400);
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining("t.used_at IS NULL AND t.expires_at>UTC_TIMESTAMP(3)"),
      [tokenHash],
    );
    expect(mockExecute).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE users SET password_hash=?"),
      expect.anything(),
    );
  });

  it("rejects an existing Intern token without revealing the role or changing the password", async () => {
    const response = await postToken();

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "ลิงก์ตั้งรหัสผ่านไม่ถูกต้องหรือหมดอายุ" });
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining("r.code<>'intern'"),
      [tokenHash],
    );
    expect(mockExecute).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE users SET password_hash=?"),
      expect.anything(),
    );
    expect(mockConnection.rollback).toHaveBeenCalledOnce();
    expect(mockConnection.commit).not.toHaveBeenCalled();
  });

  it("accepts an older unexpired token and invalidates remaining tokens after success", async () => {
    mockExecute.mockResolvedValueOnce([[{ userId: "user-1" }], []]);

    const response = await postToken();

    expect(response.status).toBe(200);
    expect(mockExecute).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining("FOR UPDATE"),
      [tokenHash],
    );
    expect(mockExecute.mock.calls[0][0]).toContain("r.code<>'intern'");
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining("DELETE FROM user_tokens WHERE user_id=? AND purpose='password_reset' AND token_hash<>?"),
      ["user-1", tokenHash],
    );
    expect(mockConnection.commit).toHaveBeenCalledTimes(1);
  });

  it("uses a row-locking token lookup to serialize concurrent reuse", async () => {
    mockExecute.mockResolvedValueOnce([[{ userId: "user-1" }], []]);

    await postToken();

    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining("FOR UPDATE"),
      [tokenHash],
    );
    expect(mockConnection.beginTransaction).toHaveBeenCalledTimes(1);
  });
});
