import { beforeEach, describe, expect, it, vi } from "vitest";

const logoutMocks = vi.hoisted(() => ({
  destroySession: vi.fn(),
  clearCsrfCookie: vi.fn(),
  validateCsrfToken: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  destroySession: logoutMocks.destroySession,
}));

vi.mock("@/lib/csrf", () => ({
  clearCsrfCookie: logoutMocks.clearCsrfCookie,
  validateCsrfToken: logoutMocks.validateCsrfToken,
}));

import { POST } from "@/app/api/auth/logout/route";

describe("POST /api/auth/logout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    logoutMocks.destroySession.mockResolvedValue(undefined);
    logoutMocks.clearCsrfCookie.mockResolvedValue(undefined);
    logoutMocks.validateCsrfToken.mockResolvedValue(true);
  });

  it("returns success after the session is revoked", async () => {
    const response = await POST(new Request("http://localhost/api/auth/logout", { method: "POST" }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(logoutMocks.destroySession).toHaveBeenCalledOnce();
    expect(logoutMocks.clearCsrfCookie).toHaveBeenCalledOnce();
  });

  it("returns an error when session revocation fails instead of reporting success", async () => {
    logoutMocks.destroySession.mockRejectedValueOnce(new Error("database unavailable"));

    const response = await POST(new Request("http://localhost/api/auth/logout", { method: "POST" }));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "ไม่สามารถออกจากระบบได้ กรุณาลองใหม่" });
    expect(logoutMocks.clearCsrfCookie).toHaveBeenCalledOnce();
  });
});
