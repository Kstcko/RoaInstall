import type { Pool, RowDataPacket } from "mysql2/promise";
import {
  createDatabasePool,
  getDatabaseConfig,
  getDatabaseErrorCode,
} from "../../src/lib/database-config.mjs";

const INTEGRATION_DATABASE_NAME = "roainstall_integration";

type Environment = Record<string, string | undefined>;

let verifiedPool: Pool | undefined;
let poolPromise: Promise<Pool> | undefined;

type PreflightStep =
  | "pool-initialization"
  | "connection-or-target-query"
  | "pool-close";

function logPreflightFailure(step: PreflightStep, error: unknown): void {
  const isTargetMismatch = error instanceof Error &&
    error.message === "INTEGRATION_DATABASE_TARGET_MISMATCH";
  const code = isTargetMismatch
    ? "INTEGRATION_DATABASE_TARGET_MISMATCH"
    : getDatabaseErrorCode(error);
  const category = isTargetMismatch
    ? "target-verification"
    : code === "DATABASE_AUTHENTICATION_FAILED"
      ? "authentication"
      : code === "DATABASE_CONNECTION_FAILED"
        ? "connection"
        : code === "DATABASE_QUERY_FAILED"
          ? "query"
          : code === "DATABASE_POOL_INITIALIZATION_FAILED"
            ? "pool"
            : "configuration";

  console.error("[integration-db-preflight]", JSON.stringify({ step, category, code }));
}

function getIntegrationPoolEnvironment(env: Environment): Environment {
  if (env.INTEGRATION_DATABASE_SSL_MODE !== "verify") {
    throw new Error("INTEGRATION_DATABASE_SSL_MODE_MUST_VERIFY");
  }

  const url = env.INTEGRATION_DATABASE_URL?.trim();
  const host = env.INTEGRATION_DATABASE_HOST?.trim();
  const port = env.INTEGRATION_DATABASE_PORT?.trim();
  const user = env.INTEGRATION_DATABASE_USER;
  const password = env.INTEGRATION_DATABASE_PASSWORD;
  const database = env.INTEGRATION_DATABASE_NAME?.trim();
  const ca = env.INTEGRATION_DATABASE_SSL_CA?.trim();
  const poolSize = env.INTEGRATION_DATABASE_POOL_SIZE?.trim();

  if (url) {
    if ([host, port, user, password, database].some((value) => value !== undefined)) {
      throw new Error("INTEGRATION_DATABASE_CONFIG_CONFLICT");
    }
    try {
      const parsedUrl = new URL(url);
      if (!parsedUrl.password) throw new Error();
    } catch {
      throw new Error("INTEGRATION_DATABASE_CONFIG_INVALID");
    }

    return {
      DATABASE_URL: url,
      DATABASE_SSL_MODE: "verify",
      DATABASE_SSL_CA: ca,
      DATABASE_POOL_SIZE: poolSize,
      NODE_ENV: env.NODE_ENV,
    };
  }

  if (!host || !port || user === undefined || !user.trim() ||
      password === undefined || password.length === 0 || !database) {
    throw new Error("INTEGRATION_DATABASE_CONFIG_INVALID");
  }
  if (database !== INTEGRATION_DATABASE_NAME) {
    throw new Error("INTEGRATION_DATABASE_TARGET_REJECTED");
  }

  return {
    DATABASE_HOST: host,
    DATABASE_PORT: port,
    DATABASE_USER: user,
    DATABASE_PASSWORD: password,
    DATABASE_NAME: database,
    DATABASE_SSL_MODE: "verify",
    DATABASE_SSL_CA: ca,
    DATABASE_POOL_SIZE: poolSize,
    NODE_ENV: env.NODE_ENV,
  };
}

function validateIntegrationConfiguration(env: Environment): Environment {
  const poolEnvironment = getIntegrationPoolEnvironment(env);
  let config: ReturnType<typeof getDatabaseConfig>;
  try {
    config = getDatabaseConfig(poolEnvironment);
  } catch {
    throw new Error("INTEGRATION_DATABASE_CONFIG_INVALID");
  }

  if (config.database !== INTEGRATION_DATABASE_NAME) {
    throw new Error("INTEGRATION_DATABASE_TARGET_REJECTED");
  }
  const ssl = config.ssl;
  if (
    typeof ssl !== "object" ||
    ssl === null ||
    ssl.rejectUnauthorized !== true
  ) {
    throw new Error("INTEGRATION_DATABASE_SSL_VERIFICATION_REQUIRED");
  }

  return poolEnvironment;
}

async function createVerifiedPool(): Promise<Pool> {
  const poolEnvironment = validateIntegrationConfiguration(process.env);
  let pool: Pool;
  try {
    pool = createDatabasePool(poolEnvironment);
  } catch (error) {
    logPreflightFailure("pool-initialization", error);
    throw new Error("INTEGRATION_DATABASE_POOL_INITIALIZATION_FAILED");
  }

  try {
    interface DatabaseNameRow extends RowDataPacket {
      database_name: string | null;
    }
    const [rows] = await pool.query<DatabaseNameRow[]>(
      "SELECT DATABASE() AS database_name",
    );
    if (rows[0]?.database_name !== INTEGRATION_DATABASE_NAME) {
      throw new Error("INTEGRATION_DATABASE_TARGET_MISMATCH");
    }
    return pool;
  } catch (error) {
    logPreflightFailure("connection-or-target-query", error);
    try {
      await pool.end();
    } catch (closeError) {
      logPreflightFailure("pool-close", closeError);
      throw new Error("INTEGRATION_DATABASE_PREFLIGHT_AND_CLOSE_FAILED");
    }
    throw new Error("INTEGRATION_DATABASE_PREFLIGHT_FAILED");
  }
}

export async function openVerifiedIntegrationDatabase(): Promise<Pool> {
  if (verifiedPool) return verifiedPool;
  if (!poolPromise) poolPromise = createVerifiedPool();

  try {
    verifiedPool = await poolPromise;
    return verifiedPool;
  } catch (error) {
    poolPromise = undefined;
    throw error;
  }
}

export function getVerifiedIntegrationDatabase(): Pool {
  if (!verifiedPool) {
    throw new Error("INTEGRATION_DATABASE_NOT_VERIFIED");
  }
  return verifiedPool;
}

export async function closeIntegrationDatabase(): Promise<void> {
  const pool = verifiedPool;
  verifiedPool = undefined;
  poolPromise = undefined;
  if (pool) await pool.end();
}

export { INTEGRATION_DATABASE_NAME };
