import { afterEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "mysql2/promise";

const mocks = vi.hoisted(() => ({ createPool: vi.fn() }));

vi.mock("mysql2/promise", () => ({ default: { createPool: mocks.createPool } }));
vi.mock("server-only", () => ({}));

import { getDatabase, isDatabaseConfigured } from "@/lib/db";
import {
  createDatabasePool,
  getDatabaseConfig,
  getDatabaseErrorCode,
} from "@/lib/database-config.mjs";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("database configuration", () => {
  it("defaults to verified TLS for the existing URL format", () => {
    const config = getDatabaseConfig({
      DATABASE_URL: "mysql://db%20user:p%40ss@tidb.example:4000/roainstall?sslaccept=strict",
    });

    expect(config).toMatchObject({
      host: "tidb.example",
      port: 4000,
      user: "db user",
      password: "p@ss",
      database: "roainstall",
      connectionLimit: 10,
      ssl: { rejectUnauthorized: true },
    });
  });

  it("allows explicit TLS opt-out in development", () => {
    const config = getDatabaseConfig({
      NODE_ENV: "development",
      DATABASE_HOST: "localhost",
      DATABASE_USER: "app",
      DATABASE_PASSWORD: "",
      DATABASE_NAME: "roainstall",
      DATABASE_SSL_MODE: "disabled",
      DATABASE_POOL_SIZE: "4",
    });

    expect(config).toMatchObject({
      host: "localhost",
      port: 3306,
      database: "roainstall",
      connectionLimit: 4,
      ssl: undefined,
    });
  });

  it("rejects TLS opt-out in production without exposing configuration details", () => {
    expect(() => getDatabaseConfig({
      NODE_ENV: "production",
      DATABASE_URL: "mysql://user:secret@db.example/roainstall",
      DATABASE_SSL_MODE: "disabled",
    })).toThrow("DATABASE_CONFIG_INVALID");
  });

  it("accepts verified TLS configuration in production", () => {
    const config = getDatabaseConfig({
      NODE_ENV: "production",
      DATABASE_URL: "mysql://user:password@db.example:4000/roainstall",
      DATABASE_SSL_MODE: "verify",
    });

    expect(config.ssl).toEqual({ rejectUnauthorized: true });
  });

  it("rejects partial, conflicting, and invalid settings without exposing credentials", () => {
    const invalidEnvironments = [
      { DATABASE_URL: "not-a-url-with-secret" },
      { DATABASE_HOST: "db.example", DATABASE_USER: "secret-user" },
      {
        DATABASE_URL: "mysql://user:secret@db.example/roainstall",
        DATABASE_HOST: "other.example",
      },
      {
        DATABASE_HOST: "db.example",
        DATABASE_USER: "user",
        DATABASE_PASSWORD: "secret",
        DATABASE_NAME: "roainstall",
        DATABASE_PORT: "70000",
      },
    ];

    for (const env of invalidEnvironments) {
      try {
        getDatabaseConfig(env);
        throw new Error("Expected invalid database configuration");
      } catch (error) {
        expect(getDatabaseErrorCode(error)).toBe("DATABASE_CONFIG_INVALID");
        expect(String(error)).not.toContain("secret");
      }
    }

    expect(getDatabaseErrorCode(new Error("DATABASE_NOT_CONFIGURED"))).toBe("DATABASE_NOT_CONFIGURED");
  });

  it("maps connection and authentication failures to safe internal codes", () => {
    expect(getDatabaseErrorCode({ code: "ECONNREFUSED" })).toBe("DATABASE_CONNECTION_FAILED");
    expect(getDatabaseErrorCode({ code: "ER_ACCESS_DENIED_ERROR" })).toBe("DATABASE_AUTHENTICATION_FAILED");
    expect(getDatabaseErrorCode({ code: "ER_PARSE_ERROR" })).toBe("DATABASE_QUERY_FAILED");
  });

  it("creates one lazy shared pool and does not connect to a real database", () => {
    const fakePool = {} as Pool;
    mocks.createPool.mockReturnValue(fakePool);
    vi.stubEnv("DATABASE_URL", "mysql://user:password@localhost:4000/roainstall");

    expect(isDatabaseConfigured()).toBe(true);
    expect(getDatabase()).toBe(fakePool);
    expect(getDatabase()).toBe(fakePool);
    expect(mocks.createPool).toHaveBeenCalledTimes(1);
    expect(mocks.createPool).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "localhost",
        database: "roainstall",
        ssl: { rejectUnauthorized: true },
      }),
    );
  });

  it("sanitizes synchronous pool initialization failures", () => {
    mocks.createPool.mockImplementation(() => {
      throw new Error("driver error with secret");
    });

    expect(() => createDatabasePool({ DATABASE_URL: "mysql://user:password@localhost/roainstall" }))
      .toThrow("DATABASE_POOL_INITIALIZATION_FAILED");
  });
});
