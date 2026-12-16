import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  execute: vi.fn(),
  validateCsrfToken: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db", () => ({ getDatabase: () => ({ execute: mocks.execute }) }));
vi.mock("@/lib/csrf", () => ({ validateCsrfToken: mocks.validateCsrfToken }));

import { PATCH } from "@/app/api/notifications/route";

const userId = "22222222-2222-4222-8222-222222222222";

describe("PATCH /api/notifications Intern read-only policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: userId, role: "intern" });
    mocks.execute.mockResolvedValue([{ affectedRows: 1 }, []]);
    mocks.validateCsrfToken.mockResolvedValue(true);
  });

  it("denies Intern notification mutations before CSRF or database access", async () => {
    const response = await PATCH(new Request("http://localhost/api/notifications", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: userId }),
    }));

    expect(response.status).toBe(403);
    expect(mocks.validateCsrfToken).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
  });
});
