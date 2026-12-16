import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createConnection: vi.fn(),
  getDatabaseConfig: vi.fn(),
  connection: {
    execute: vi.fn(),
    end: vi.fn(),
  },
}));

vi.mock("mysql2/promise", () => ({ default: { createConnection: mocks.createConnection } }));
vi.mock("@/lib/database-config.mjs", () => ({ getDatabaseConfig: mocks.getDatabaseConfig }));

const previewBranch = "preview/c80dc8e";
const diagnosticSecret = randomBytes(32).toString("hex");
const generatedCredential = () => randomBytes(32).toString("hex");

function request(secret?: string) {
  return new Request("https://preview.example/api/diagnostics/database-target", {
    headers: secret ? { Authorization: `Bearer ${secret}` } : {},
  });
}

function targetConfig() {
  return {
    host: "gateway01.ap-southeast-1.prod.aws.tidbcloud.com",
    port: 4000,
    user: generatedCredential(),
    password: generatedCredential(),
    database: "roainstall",
    ssl: { rejectUnauthorized: true },
    timezone: "Z",
    dateStrings: true,
  };
}

describe("/api/diagnostics/database-target", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("VERCEL_GIT_COMMIT_REF", previewBranch);
    vi.stubEnv("PREVIEW_DIAGNOSTIC_SECRET", diagnosticSecret);
    vi.stubEnv("DATABASE_URL", "runtime-url-present");
    mocks.getDatabaseConfig.mockReturnValue(targetConfig());
    mocks.createConnection.mockResolvedValue(mocks.connection);
    mocks.connection.execute.mockResolvedValue([[
      {
        database_name: "roainstall",
        server_hostname: "tidb-server",
        server_port: 4000,
        database_version: "TiDB",
      },
    ], []]);
    mocks.connection.end.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(["production", "development"] as const)(
    "rejects %s before configuration or connection",
    async (environment) => {
      vi.stubEnv("VERCEL_ENV", environment);
      const { GET } = await import("@/app/api/diagnostics/database-target/route");

      const response = await GET(request(diagnosticSecret));

      expect(response.status).toBe(404);
      expect(mocks.getDatabaseConfig).not.toHaveBeenCalled();
      expect(mocks.createConnection).not.toHaveBeenCalled();
    },
  );

  it("rejects a different deployment branch before configuration or connection", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_REF", "integration");
    const { GET } = await import("@/app/api/diagnostics/database-target/route");

    const response = await GET(request(diagnosticSecret));

    expect(response.status).toBe(404);
    expect(mocks.getDatabaseConfig).not.toHaveBeenCalled();
    expect(mocks.createConnection).not.toHaveBeenCalled();
  });

  it("rejects a missing diagnostic secret before configuration or connection", async () => {
    vi.stubEnv("PREVIEW_DIAGNOSTIC_SECRET", "");
    const { GET } = await import("@/app/api/diagnostics/database-target/route");

    const response = await GET(request());

    expect(response.status).toBe(404);
    expect(mocks.getDatabaseConfig).not.toHaveBeenCalled();
    expect(mocks.createConnection).not.toHaveBeenCalled();
  });

  it("rejects an incorrect diagnostic secret before configuration or connection", async () => {
    const { GET } = await import("@/app/api/diagnostics/database-target/route");

    const response = await GET(request(generatedCredential()));

    expect(response.status).toBe(404);
    expect(mocks.getDatabaseConfig).not.toHaveBeenCalled();
    expect(mocks.createConnection).not.toHaveBeenCalled();
  });

  it("connects only to the explicitly allowed Preview database target", async () => {
    const { GET } = await import("@/app/api/diagnostics/database-target/route");

    const response = await GET(request(diagnosticSecret));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      environment: "preview",
      git_branch: previewBranch,
      configured_host: "gateway01.ap-southeast-1.prod.aws.tidbcloud.com",
      configured_port: 4000,
      configured_database: "roainstall",
      actual_database: "roainstall",
      server_hostname: "tidb-server",
      server_port: 4000,
      database_version: "TiDB",
    });
    expect(mocks.createConnection).toHaveBeenCalledWith(expect.objectContaining({
      host: "gateway01.ap-southeast-1.prod.aws.tidbcloud.com",
      port: 4000,
      database: "roainstall",
      ssl: { rejectUnauthorized: true },
      connectTimeout: 5000,
    }));
    expect(mocks.connection.execute).toHaveBeenCalledOnce();
    expect(mocks.connection.execute).toHaveBeenCalledWith(
      "SELECT DATABASE() AS database_name, @@hostname AS server_hostname, @@port AS server_port, VERSION() AS database_version",
    );
    expect(mocks.connection.end).toHaveBeenCalledOnce();
  });

  it("rejects a configured database target outside the Preview allowlist without connecting", async () => {
    mocks.getDatabaseConfig.mockReturnValue({
      ...targetConfig(),
      host: "production-db.example",
    });
    const { GET } = await import("@/app/api/diagnostics/database-target/route");

    const response = await GET(request(diagnosticSecret));

    expect(response.status).toBe(404);
    expect(mocks.createConnection).not.toHaveBeenCalled();
  });

  it("rejects malformed database configuration without exposing its error", async () => {
    const internalError = generatedCredential();
    mocks.getDatabaseConfig.mockImplementation(() => {
      throw new Error(internalError);
    });
    const { GET } = await import("@/app/api/diagnostics/database-target/route");

    const response = await GET(request(diagnosticSecret));
    const body = await response.text();

    expect(response.status).toBe(503);
    expect(body).not.toContain(internalError);
    expect(body).not.toContain("stack");
    expect(mocks.createConnection).not.toHaveBeenCalled();
  });

  it("closes the connection and hides SQL errors", async () => {
    const internalError = generatedCredential();
    mocks.connection.execute.mockRejectedValue(new Error(internalError));
    const { GET } = await import("@/app/api/diagnostics/database-target/route");

    const response = await GET(request(diagnosticSecret));
    const body = await response.text();

    expect(response.status).toBe(503);
    expect(body).not.toContain(internalError);
    expect(body).not.toContain("stack");
    expect(mocks.connection.end).toHaveBeenCalledOnce();
  });

  it("does not return credentials or diagnostic secrets", async () => {
    const config = targetConfig();
    mocks.getDatabaseConfig.mockReturnValue(config);
    const { GET } = await import("@/app/api/diagnostics/database-target/route");

    const response = await GET(request(diagnosticSecret));
    const body = await response.text();

    expect(body).not.toContain(config.user);
    expect(body).not.toContain(config.password);
    expect(body).not.toContain(diagnosticSecret);
    expect(body).not.toContain("DATABASE_URL");
    expect(body).not.toContain("PREVIEW_DIAGNOSTIC_SECRET");
  });
});
