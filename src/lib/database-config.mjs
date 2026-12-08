import mysql from "mysql2/promise";

const AUTHENTICATION_ERROR_CODES = new Set([
  "ER_ACCESS_DENIED_ERROR",
  "ER_DBACCESS_DENIED_ERROR",
]);

const CONNECTION_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "PROTOCOL_SEQUENCE_TIMEOUT",
  "PROTOCOL_CONNECTION_LOST",
  "PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR",
  "CERT_HAS_EXPIRED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

const EXPLICIT_DATABASE_VARIABLES = [
  "DATABASE_HOST",
  "DATABASE_PORT",
  "DATABASE_USER",
  "DATABASE_PASSWORD",
  "DATABASE_NAME",
];

export class DatabaseError extends Error {
  /** @param {"DATABASE_NOT_CONFIGURED" | "DATABASE_CONFIG_INVALID" | "DATABASE_POOL_INITIALIZATION_FAILED"} code */
  constructor(code) {
    super(code);
    this.name = "DatabaseError";
    this.code = code;
  }
}

/**
 * @param {Record<string, string | undefined>} [env]
 * @returns {import("mysql2/promise").PoolOptions}
 */
export function getDatabaseConfig(env = process.env) {
  const urlValue = env.DATABASE_URL?.trim();
  const explicitValues = EXPLICIT_DATABASE_VARIABLES.map((name) => env[name]);
  const hasExplicitValues = explicitValues.some((value) => value !== undefined);

  if (!urlValue && !hasExplicitValues) {
    throw new DatabaseError("DATABASE_NOT_CONFIGURED");
  }

  let host;
  let port;
  let user;
  let password;
  let database;

  if (urlValue) {
    if (hasExplicitValues) {
      throw new DatabaseError("DATABASE_CONFIG_INVALID");
    }

    try {
      const url = new URL(urlValue);
      if (url.protocol !== "mysql:" || !url.hostname || !url.username) {
        throw new Error();
      }

      const path = decodeURIComponent(url.pathname.slice(1));
      const decodedUser = decodeURIComponent(url.username);
      if (!path || path.includes("/")) {
        throw new Error();
      }
      if (!decodedUser.trim()) throw new Error();

      host = url.hostname;
      port = parsePort(url.port || "4000");
      user = decodedUser;
      password = decodeURIComponent(url.password);
      database = path;
    } catch {
      throw new DatabaseError("DATABASE_CONFIG_INVALID");
    }
  } else {
    if (
      env.DATABASE_HOST === undefined ||
      env.DATABASE_HOST.trim() === "" ||
      env.DATABASE_USER === undefined ||
      env.DATABASE_USER === "" ||
      env.DATABASE_PASSWORD === undefined ||
      env.DATABASE_NAME === undefined ||
      env.DATABASE_NAME.trim() === "" ||
      env.DATABASE_PORT === ""
    ) {
      throw new DatabaseError("DATABASE_CONFIG_INVALID");
    }

    host = env.DATABASE_HOST.trim();
    user = env.DATABASE_USER;
    password = env.DATABASE_PASSWORD;
    database = env.DATABASE_NAME.trim();
    port = parsePort(env.DATABASE_PORT || "3306");
    if (!host || !user || !database) {
      throw new DatabaseError("DATABASE_CONFIG_INVALID");
    }
  }

  const sslMode = env.DATABASE_SSL_MODE?.trim() || "verify";
  if (sslMode !== "verify" && sslMode !== "disabled") {
    throw new DatabaseError("DATABASE_CONFIG_INVALID");
  }
  if (sslMode === "disabled" && env.NODE_ENV === "production") {
    throw new DatabaseError("DATABASE_CONFIG_INVALID");
  }

  const configuredCa = env.DATABASE_SSL_CA?.trim();
  const legacyCa = env.TIDB_CA_CERT?.trim();
  if (configuredCa && legacyCa && configuredCa !== legacyCa) {
    throw new DatabaseError("DATABASE_CONFIG_INVALID");
  }
  const ca = configuredCa || legacyCa;
  if (sslMode === "disabled" && ca) {
    throw new DatabaseError("DATABASE_CONFIG_INVALID");
  }

  const connectionLimit = parsePoolSize(env.DATABASE_POOL_SIZE);

  return {
    host,
    port,
    user,
    password,
    database,
    waitForConnections: true,
    connectionLimit,
    enableKeepAlive: true,
    timezone: "Z",
    dateStrings: true,
    ssl: sslMode === "verify" ? { rejectUnauthorized: true, ...(ca ? { ca } : {}) } : undefined,
  };
}

/**
 * @param {Record<string, string | undefined>} [env]
 * @returns {import("mysql2/promise").Pool}
 */
export function createDatabasePool(env = process.env) {
  try {
    return mysql.createPool(getDatabaseConfig(env));
  } catch (error) {
    if (error instanceof DatabaseError) throw error;
    throw new DatabaseError("DATABASE_POOL_INITIALIZATION_FAILED");
  }
}

/**
 * @param {unknown} error
 * @returns {"DATABASE_NOT_CONFIGURED" | "DATABASE_CONFIG_INVALID" | "DATABASE_POOL_INITIALIZATION_FAILED" | "DATABASE_AUTHENTICATION_FAILED" | "DATABASE_CONNECTION_FAILED" | "DATABASE_QUERY_FAILED"}
 */
export function getDatabaseErrorCode(error) {
  const rawCode = error && typeof error === "object" && "code" in error
    ? String(error.code)
    : error instanceof Error
      ? error.message
      : "";
  switch (rawCode) {
    case "DATABASE_NOT_CONFIGURED":
      return "DATABASE_NOT_CONFIGURED";
    case "DATABASE_CONFIG_INVALID":
      return "DATABASE_CONFIG_INVALID";
    case "DATABASE_POOL_INITIALIZATION_FAILED":
      return "DATABASE_POOL_INITIALIZATION_FAILED";
  }
  const code = rawCode;
  if (AUTHENTICATION_ERROR_CODES.has(code)) return "DATABASE_AUTHENTICATION_FAILED";
  if (CONNECTION_ERROR_CODES.has(code)) return "DATABASE_CONNECTION_FAILED";
  return "DATABASE_QUERY_FAILED";
}

/** @param {string} value */
function parsePort(value) {
  if (!/^\d+$/.test(value)) {
    throw new DatabaseError("DATABASE_CONFIG_INVALID");
  }
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new DatabaseError("DATABASE_CONFIG_INVALID");
  }
  return port;
}

/** @param {string | undefined} value */
function parsePoolSize(value) {
  if (value === undefined || value === "") return 10;
  if (!/^\d+$/.test(value)) {
    throw new DatabaseError("DATABASE_CONFIG_INVALID");
  }
  const size = Number(value);
  if (!Number.isSafeInteger(size) || size < 1 || size > 100) {
    throw new DatabaseError("DATABASE_CONFIG_INVALID");
  }
  return size;
}
