import {
  randomBytes,
  randomUUID,
  scryptSync,
} from "node:crypto";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createDatabasePool,
  getDatabaseConfig,
} from "../src/lib/database-config.mjs";

const INTEGRATION_DATABASE_NAME = "roainstall_integration";
const SUPPORTED_ROLE_CODES = new Set([
  "admin",
  "store",
  "user",
  "head_technician",
  "technician",
  "intern",
]);
const SAFE_ERROR_MESSAGES = new Set([
  "Username must be 3-80 characters: letters, numbers, dot, underscore or hyphen.",
  "Invalid email address.",
  "Display name must be 1-160 characters.",
  "Password must contain 8-16 characters.",
  "Passwords do not match.",
  "Unsupported role.",
  "An admin account already exists. Bootstrap cancelled.",
  "Username or email already exists.",
  "Exactly one active role is required.",
  "INTEGRATION_DATABASE_SSL_VERIFICATION_REQUIRED",
  "INTEGRATION_DATABASE_CONFIG_CONFLICT",
  "INTEGRATION_DATABASE_CONFIG_INVALID",
  "INTEGRATION_DATABASE_TARGET_REJECTED",
  "INTEGRATION_DATABASE_TARGET_MISMATCH",
  "Unsupported command option.",
]);

export function parseCliOptions(args = process.argv.slice(2)) {
  let roleCode = "user";
  let showHelp = false;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--help" || argument === "-h") {
      showHelp = true;
      continue;
    }

    let value;
    if (argument === "--role") {
      value = args[index + 1];
      index += 1;
    } else if (argument.startsWith("--role=")) {
      value = argument.slice("--role=".length);
    } else {
      throw new Error("Unsupported command option.");
    }

    if (!value || !SUPPORTED_ROLE_CODES.has(value)) throw new Error("Unsupported role.");
    roleCode = value;
  }

  return { roleCode, showHelp };
}

export function validateAccountInput(input) {
  const username = typeof input.username === "string" ? input.username.trim() : "";
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  const displayName = typeof input.displayName === "string" ? input.displayName.trim() : "";
  const password = typeof input.password === "string" ? input.password : "";
  const confirmation = typeof input.confirmation === "string" ? input.confirmation : "";
  const roleCode = typeof input.roleCode === "string" ? input.roleCode : "";

  if (!/^[a-zA-Z0-9._-]{3,80}$/.test(username)) {
    throw new Error("Username must be 3-80 characters: letters, numbers, dot, underscore or hyphen.");
  }
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Invalid email address.");
  }
  if (!displayName || displayName.length > 160) {
    throw new Error("Display name must be 1-160 characters.");
  }
  if (password.length < 8 || password.length > 16) {
    throw new Error("Password must contain 8-16 characters.");
  }
  if (password !== confirmation) throw new Error("Passwords do not match.");
  if (!SUPPORTED_ROLE_CODES.has(roleCode)) throw new Error("Unsupported role.");

  return { username, email, displayName, password, roleCode };
}

export function getIntegrationDatabaseEnvironment(env = process.env) {
  if (env.INTEGRATION_DATABASE_SSL_MODE !== "verify") {
    throw new Error("INTEGRATION_DATABASE_SSL_VERIFICATION_REQUIRED");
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
      if (!new URL(url).password) throw new Error();
    } catch {
      throw new Error("INTEGRATION_DATABASE_CONFIG_INVALID");
    }

    return {
      DATABASE_URL: url,
      DATABASE_SSL_MODE: "verify",
      DATABASE_SSL_CA: ca,
      DATABASE_POOL_SIZE: poolSize,
      NODE_ENV: "development",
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
    NODE_ENV: "development",
  };
}

function promptHidden(label) {
  return new Promise((resolve) => {
    stdout.write(label);

    const input = stdin;
    const wasRaw = input.isRaw;

    input.setRawMode?.(true);
    input.resume();

    let value = "";

    const onData = (chunk) => {
      const char = chunk.toString("utf8");

      if (char === "\u0003") {
        stdout.write("\n");
        cleanup();
        process.exit(130);
      }

      if (char === "\r" || char === "\n") {
        stdout.write("\n");
        cleanup();
        resolve(value);
        return;
      }

      if (char === "\u007f" || char === "\b") {
        value = value.slice(0, -1);
        return;
      }

      if (char >= " ") value += char;
    };

    function cleanup() {
      input.removeListener("data", onData);
      if (wasRaw !== undefined) input.setRawMode(wasRaw);
      input.pause();
    }

    input.on("data", onData);
  });
}

export async function createAccount(db, account) {
  let connection;

  try {
    connection = await db.getConnection();
    await connection.beginTransaction();

    const [roles] = await connection.execute(
      "SELECT id FROM roles WHERE code = ? AND is_active = TRUE FOR UPDATE",
      [account.roleCode],
    );
    if (roles.length !== 1) throw new Error("Exactly one active role is required.");
    const roleId = roles[0].id;

    if (account.roleCode === "admin") {
      const [existingAdmins] = await connection.execute(
        "SELECT id FROM users WHERE role_id = ? LIMIT 1",
        [roleId],
      );
      if (existingAdmins.length > 0) {
        throw new Error("An admin account already exists. Bootstrap cancelled.");
      }
    }

    const [duplicates] = await connection.execute(
      "SELECT id FROM users WHERE username = ? OR email = ? LIMIT 1",
      [account.username, account.email],
    );
    if (duplicates.length > 0) throw new Error("Username or email already exists.");

    const salt = randomBytes(16).toString("hex");
    const digest = scryptSync(account.password, salt, 64).toString("hex");
    const passwordHash = `scrypt$${salt}$${digest}`;

    await connection.execute(
      `INSERT INTO users
        (id, username, email, display_name, password_hash, role_id, is_active)
       VALUES (?, ?, ?, ?, ?, ?, TRUE)`,
      [
        randomUUID(),
        account.username,
        account.email,
        account.displayName,
        passwordHash,
        roleId,
      ],
    );
    await connection.commit();
  } catch (error) {
    if (connection) await connection.rollback();
    if (error && typeof error === "object" && "code" in error && error.code === "ER_DUP_ENTRY") {
      throw new Error("Username or email already exists.");
    }
    throw error;
  } finally {
    connection?.release();
  }
}

async function main() {
  let db;
  let rl;

  try {
    const { roleCode, showHelp } = parseCliOptions();
    if (showHelp) {
      console.log("Usage: npm run admin:create -- [--role admin|store|user|head_technician|technician|intern]");
      console.log("npm run admin:create defaults to admin; direct CLI invocation defaults to user.");
      console.log("Database access is restricted to the integration database.");
      return;
    }

    const databaseEnvironment = getIntegrationDatabaseEnvironment();
    const databaseConfig = getDatabaseConfig(databaseEnvironment);
    if (databaseConfig.database !== INTEGRATION_DATABASE_NAME) {
      throw new Error("INTEGRATION_DATABASE_TARGET_REJECTED");
    }
    if (
      typeof databaseConfig.ssl !== "object" ||
      databaseConfig.ssl === null ||
      databaseConfig.ssl.rejectUnauthorized !== true
    ) {
      throw new Error("INTEGRATION_DATABASE_SSL_VERIFICATION_REQUIRED");
    }

    rl = createInterface({ input: stdin, output: stdout });
    console.log(`\n=== RoaInstall Account Setup (${roleCode}) ===\n`);

    const username = (await rl.question("Username: ")).trim();
    const email = (await rl.question("Email: ")).trim().toLowerCase();
    const displayName = (await rl.question("Display name: ")).trim();

    rl.close();

    const password = await promptHidden("Password (8-16 characters): ");
    const confirmation = await promptHidden("Confirm password: ");

    const account = validateAccountInput({
      username,
      email,
      displayName,
      password,
      confirmation,
      roleCode,
    });

    db = createDatabasePool(databaseEnvironment);
    const [targetRows] = await db.query("SELECT DATABASE() AS database_name");
    if (targetRows[0]?.database_name !== INTEGRATION_DATABASE_NAME) {
      throw new Error("INTEGRATION_DATABASE_TARGET_MISMATCH");
    }

    await createAccount(db, account);
    console.log(`\nSUCCESS: ${roleCode} account created.`);
    console.log(`Username: ${account.username}`);
    console.log("Password: not displayed or saved.");
  } finally {
    rl?.close();
    await db?.end();
  }
}

function getSafeErrorMessage(error) {
  if (error && typeof error === "object" && "code" in error) {
    const code = String(error.code);
    if (/^[A-Z0-9_]+$/.test(code)) return code;
  }
  if (error instanceof Error && SAFE_ERROR_MESSAGES.has(error.message)) return error.message;
  return "ACCOUNT_CREATION_FAILED";
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (import.meta.url === invokedPath) {
  main().catch((error) => {
    console.error("\nFAILED:", getSafeErrorMessage(error));
    process.exitCode = 1;
  });
}