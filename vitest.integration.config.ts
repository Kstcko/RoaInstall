import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";
import path from "node:path";
import { parseEnv } from "node:util";

const INTEGRATION_ENV_KEYS = [
  "INTEGRATION_DATABASE_URL",
  "INTEGRATION_DATABASE_HOST",
  "INTEGRATION_DATABASE_PORT",
  "INTEGRATION_DATABASE_USER",
  "INTEGRATION_DATABASE_PASSWORD",
  "INTEGRATION_DATABASE_NAME",
  "INTEGRATION_DATABASE_SSL_MODE",
  "INTEGRATION_DATABASE_SSL_CA",
  "INTEGRATION_DATABASE_POOL_SIZE",
  "INTEGRATION_TEST_LOCK_PATH",
] as const;

function loadIntegrationEnvironment(): void {
  let contents: string;
  try {
    contents = readFileSync(path.resolve(process.cwd(), ".env.local"), "utf8");
  } catch {
    throw new Error("INTEGRATION_ENV_FILE_UNAVAILABLE");
  }

  let parsed: ReturnType<typeof parseEnv>;
  try {
    parsed = parseEnv(contents);
  } catch {
    throw new Error("INTEGRATION_ENV_FILE_INVALID");
  }

  for (const key of INTEGRATION_ENV_KEYS) {
    if (process.env[key] === undefined && parsed[key] !== undefined) {
      process.env[key] = parsed[key];
    }
  }
}

loadIntegrationEnvironment();

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve("./src"),
    },
  },
  test: {
    globalSetup: ["./tests/integration/global-setup.ts"],
    environment: "node",
    include: ["tests/integration/**/*.integration.ts"],
    exclude: ["**/node_modules/**", "**/.next/**", "**/out/**", "**/coverage/**"],
    setupFiles: ["./vitest.setup.ts", "./tests/integration/setup.ts"],
    globals: true,
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
