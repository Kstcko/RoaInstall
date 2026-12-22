import { randomUUID } from "node:crypto";
import { open, readFile, unlink } from "node:fs/promises";
import path from "node:path";

type LockRecord = {
  runId: string;
  processId: number;
  startedAt: string;
};

function getLockPath(): string {
  const configuredPath = process.env.INTEGRATION_TEST_LOCK_PATH?.trim();
  if (!configuredPath || !path.isAbsolute(configuredPath)) {
    throw new Error("INTEGRATION_TEST_LOCK_PATH_REQUIRED");
  }
  return configuredPath;
}

function readLockRecord(contents: string): LockRecord {
  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch {
    throw new Error("INTEGRATION_TEST_LOCK_OWNERSHIP_UNVERIFIED");
  }
  if (
    !value ||
    typeof value !== "object" ||
    !("runId" in value) ||
    typeof value.runId !== "string" ||
    !("processId" in value) ||
    typeof value.processId !== "number" ||
    !("startedAt" in value) ||
    typeof value.startedAt !== "string"
  ) {
    throw new Error("INTEGRATION_TEST_LOCK_OWNERSHIP_UNVERIFIED");
  }
  return value as LockRecord;
}

export async function acquireIntegrationTestRunLock(): Promise<() => Promise<void>> {
  const lockPath = getLockPath();
  const lock: LockRecord = {
    runId: randomUUID(),
    processId: process.pid,
    startedAt: new Date().toISOString(),
  };

  let handle;
  try {
    handle = await open(lockPath, "wx", 0o600);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "EEXIST") {
      throw new Error("INTEGRATION_TEST_ALREADY_RUNNING_OR_STALE_LOCK");
    }
    throw new Error("INTEGRATION_TEST_LOCK_UNAVAILABLE");
  }

  try {
    await handle.writeFile(`${JSON.stringify(lock)}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }

  return async () => {
    let existing: LockRecord;
    try {
      existing = readLockRecord(await readFile(lockPath, "utf8"));
    } catch {
      throw new Error("INTEGRATION_TEST_LOCK_OWNERSHIP_UNVERIFIED");
    }
    if (existing.runId !== lock.runId || existing.processId !== lock.processId) {
      throw new Error("INTEGRATION_TEST_LOCK_OWNERSHIP_UNVERIFIED");
    }
    try {
      await unlink(lockPath);
    } catch {
      throw new Error("INTEGRATION_TEST_LOCK_RELEASE_FAILED");
    }
  };
}
