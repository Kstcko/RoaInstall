import { cookies } from "next/headers";
import type { RowDataPacket } from "mysql2/promise";
import { describe, expect, it, vi } from "vitest";
import { GET as getPendingSiteUpdates } from "../../src/app/api/site-updates/pending/route";
import { getDatabase } from "../../src/lib/db";
import {
  closeIntegrationDatabase,
  getVerifiedIntegrationDatabase,
} from "./database";

const TEST_USER_ID = "22222222-2222-4222-8222-222222222222";
const TEST_SESSION_TOKEN = "integration-provider-canary";

type TestUserRow = RowDataPacket & {
  id: string;
  username: string;
  email: string;
  phone: string | null;
  displayName: string;
  avatar: string | null;
  avatarStyle: string | null;
  role: string;
};

type TestPermissionRow = RowDataPacket & {
  role: string;
  allowed: number;
  overrideAllowed: number | null;
};

describe("Integration database provider isolation", () => {
  it("routes API and shared auth queries through the verified pool despite DATABASE_URL", async () => {
    const previousDatabaseUrl = process.env.DATABASE_URL;
    const cookieStore = await cookies();
    const pool = getVerifiedIntegrationDatabase();
    const execute = vi.spyOn(pool, "execute");
    const userRow: TestUserRow = {
      constructor: { name: "RowDataPacket" },
      id: TEST_USER_ID,
      username: "isolation-canary",
      email: "isolation-canary@example.test",
      phone: null,
      displayName: "Isolation Canary",
      avatar: null,
      avatarStyle: null,
      role: "admin",
    };
    const permissionRow: TestPermissionRow = {
      constructor: { name: "RowDataPacket" },
      role: "admin",
      allowed: 1,
      overrideAllowed: null,
    };

    try {
      process.env.DATABASE_URL = "mysql://invalid";
      cookieStore.set("roainstall_session", TEST_SESSION_TOKEN);
      execute
        .mockResolvedValueOnce([[userRow], []])
        .mockResolvedValueOnce([[permissionRow], []])
        .mockResolvedValueOnce([[], []]);

      expect(getDatabase()).toBe(pool);
      const response = await getPendingSiteUpdates();

      expect(response.status).toBe(200);
      expect(execute).toHaveBeenCalledTimes(3);
      expect(execute.mock.calls[0][0]).toContain("FROM auth_sessions s");
      expect(execute.mock.calls[1][0]).toContain("LEFT JOIN permissions p");
      expect(execute.mock.calls[2][0]).toContain("FROM site_updates");
    } finally {
      cookieStore.delete("roainstall_session");
      execute.mockRestore();
      if (previousDatabaseUrl === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = previousDatabaseUrl;
      }
    }
  });

  it("fails closed instead of falling back when the verified pool is unavailable", async () => {
    const previousDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = "mysql://invalid";

    try {
      await closeIntegrationDatabase();
      expect(() => getDatabase()).toThrow("INTEGRATION_DATABASE_NOT_VERIFIED");
    } finally {
      if (previousDatabaseUrl === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = previousDatabaseUrl;
      }
    }
  });
});
