import { describe, it, expect, vi, beforeEach } from "vitest";

const mockExecute = vi.fn();
const mockGetDatabase = vi.fn(() => ({
  execute: mockExecute,
  getConnection: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDatabase: mockGetDatabase,
}));

vi.mock("@/lib/csrf", () => ({
  validateCsrfToken: vi.fn(async () => false),
  setCsrfCookie: vi.fn(async () => {}),
  generateCsrfToken: vi.fn(() => "test-csrf-token"),
}));

vi.mock("@/lib/auth", () => ({
  getCurrentUser: vi.fn(async () => ({ id: "user1", username: "test", displayName: "Test", role: "admin" })),
  destroySession: vi.fn(async () => {}),
}));

vi.mock("@/lib/permissions", () => ({
  requirePermission: vi.fn(async () => {}),
  getUserPermissions: vi.fn(async () => []),
}));

describe("CSRF rejection on mutating endpoints", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("POST /api/auth/logout should reject missing CSRF", async () => {
    const { POST } = await import("@/app/api/auth/logout/route");
    const request = new Request("http://localhost/api/auth/logout", {
      method: "POST",
    });
    const response = await POST(request);
    expect(response.status).toBe(403);
  });

  it("PATCH /api/profile should reject missing CSRF after auth passes", async () => {
    const { PATCH } = await import("@/app/api/profile/route");
    const request = new Request("http://localhost/api/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ displayName: "Test" }),
    });
    const response = await PATCH(request);
    expect(response.status).toBe(403);
  });

  it("POST /api/jobs should reject missing CSRF after auth passes", async () => {
    const { POST } = await import("@/app/api/jobs/route");
    const request = new Request("http://localhost/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jobNumber: "JOB-001", items: [] }),
    });
    const response = await POST(request);
    expect(response.status).toBe(403);
  });

  it("PATCH /api/staff/permissions should reject missing CSRF after auth passes", async () => {
    const { PATCH } = await import("@/app/api/staff/permissions/route");
    const request = new Request("http://localhost/api/staff/permissions", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roleCode: "store", permissions: [] }),
    });
    const response = await PATCH(request);
    expect(response.status).toBe(403);
  });
});
