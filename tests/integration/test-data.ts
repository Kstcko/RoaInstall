import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import {
  getVerifiedIntegrationDatabase,
  INTEGRATION_DATABASE_NAME,
} from "./database";

const RUN_DIRECTORY = path.resolve(process.cwd(), "data", ".integration-test-runs");
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DEFAULT_STALE_AGE_MS = 24 * 60 * 60 * 1000;

const CLEANUP_TABLES = [
  "auth_sessions",
  "user_tokens",
  "users",
  "install_jobs",
  "install_job_items",
  "item_assignments",
  "item_assignment_logs",
  "item_progress",
  "item_progress_logs",
  "job_status_logs",
  "report_sessions",
  "audit_logs",
  "user_notifications",
  "site_updates",
  "site_update_reads",
  "user_permission_overrides",
] as const;

type CleanupTable = (typeof CLEANUP_TABLES)[number];
type InsertValue = string | number | boolean | Date | Buffer | null;
type RecordState = "planned" | "created" | "deleting" | "deleted" | "manual_review";
type RunState = "active" | "cleanup_failed" | "needs_manual_review" | "cleaned";

type OwnedRecord = {
  table: CleanupTable;
  id: string;
  state: RecordState;
};

type RunManifest = {
  version: 1;
  runId: string;
  databaseName: typeof INTEGRATION_DATABASE_NAME;
  startedAt: string;
  state: RunState;
  records: OwnedRecord[];
};

type ForeignKeyRow = RowDataPacket & {
  table_name: string;
  column_name: string;
  referenced_table_name: string;
  referenced_column_name: string;
};

type SelfReferenceRow = RowDataPacket & {
  id: string;
};

const activeRegistries = new Set<IntegrationTestDataRegistry>();

function manifestPath(runId: string): string {
  if (!UUID_PATTERN.test(runId)) throw new Error("INTEGRATION_RUN_ID_INVALID");
  return path.join(RUN_DIRECTORY, `${runId}.json`);
}

function isCleanupTable(value: unknown): value is CleanupTable {
  return typeof value === "string" && CLEANUP_TABLES.some((table) => table === value);
}

function validateManifest(value: unknown, expectedRunId?: string): RunManifest {
  if (!value || typeof value !== "object") throw new Error("INTEGRATION_RUN_MANIFEST_INVALID");
  const manifest = value as Partial<RunManifest>;
  if (
    manifest.version !== 1 ||
    typeof manifest.runId !== "string" ||
    !UUID_PATTERN.test(manifest.runId) ||
    (expectedRunId !== undefined && manifest.runId !== expectedRunId) ||
    manifest.databaseName !== INTEGRATION_DATABASE_NAME ||
    typeof manifest.startedAt !== "string" ||
    !Number.isFinite(Date.parse(manifest.startedAt)) ||
    !["active", "cleanup_failed", "needs_manual_review", "cleaned"].includes(String(manifest.state)) ||
    !Array.isArray(manifest.records)
  ) {
    throw new Error("INTEGRATION_RUN_MANIFEST_INVALID");
  }

  const records = manifest.records as OwnedRecord[];
  const recordKeys = new Set<string>();
  if (records.some((record) =>
    !record ||
    !isCleanupTable(record.table) ||
    typeof record.id !== "string" ||
    !UUID_PATTERN.test(record.id) ||
    !["planned", "created", "deleting", "deleted", "manual_review"].includes(record.state)
  )) {
    throw new Error("INTEGRATION_RUN_MANIFEST_INVALID");
  }
  for (const record of records) {
    const key = `${record.table}\0${record.id}`;
    if (recordKeys.has(key)) throw new Error("INTEGRATION_RUN_MANIFEST_INVALID");
    recordKeys.add(key);
  }

  return manifest as RunManifest;
}

async function writeManifest(manifest: RunManifest): Promise<void> {
  await mkdir(RUN_DIRECTORY, { recursive: true, mode: 0o700 });
  const destination = manifestPath(manifest.runId);
  const temporary = `${destination}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });
  await rename(temporary, destination);
}

async function createManifest(manifest: RunManifest): Promise<void> {
  await mkdir(RUN_DIRECTORY, { recursive: true, mode: 0o700 });
  const file = await open(manifestPath(manifest.runId), "wx", 0o600);
  try {
    await file.writeFile(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    await file.sync();
  } finally {
    await file.close();
  }
}

async function readManifest(runId: string): Promise<RunManifest> {
  const raw = await readFile(manifestPath(runId), "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("INTEGRATION_RUN_MANIFEST_INVALID");
  }
  return validateManifest(parsed, runId);
}

async function resolveCleanupTableOrder(records: readonly OwnedRecord[]): Promise<CleanupTable[]> {
  const tables: CleanupTable[] = [...new Set<CleanupTable>(records.map((record) => record.table))];
  if (!tables.length) return [];

  const placeholders = tables.map(() => "?").join(",");
  let rows: ForeignKeyRow[];
  try {
    const [result] = await getVerifiedIntegrationDatabase().execute<ForeignKeyRow[]>(
      `SELECT TABLE_NAME AS table_name,COLUMN_NAME AS column_name,
        REFERENCED_TABLE_NAME AS referenced_table_name,
        REFERENCED_COLUMN_NAME AS referenced_column_name
       FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE
       WHERE TABLE_SCHEMA=DATABASE()
         AND REFERENCED_TABLE_NAME IS NOT NULL
         AND TABLE_NAME IN (${placeholders})
         AND REFERENCED_TABLE_NAME IN (${placeholders})`,
      [...tables, ...tables],
    );
    rows = result;
  } catch {
    throw new Error("INTEGRATION_FOREIGN_KEY_ORDER_UNAVAILABLE");
  }

  const tableSet = new Set(tables);
  const parentsByChild = new Map<CleanupTable, Set<CleanupTable>>(
    tables.map((table) => [table, new Set<CleanupTable>()]),
  );
  const indegree = new Map<CleanupTable, number>(tables.map((table) => [table, 0]));

  for (const row of rows) {
    const child = row.table_name;
    const parent = row.referenced_table_name;
    if (
      !isCleanupTable(child) ||
      !isCleanupTable(parent) ||
      !tableSet.has(child) ||
      !tableSet.has(parent)
    ) {
      throw new Error("INTEGRATION_FOREIGN_KEY_METADATA_INVALID");
    }
    if (child === parent) {
      if (
        child !== "users" ||
        row.column_name !== "suspended_by" ||
        row.referenced_column_name !== "id"
      ) {
        throw new Error("INTEGRATION_FOREIGN_KEY_ORDER_UNSUPPORTED");
      }

      const ownedUserIds = records
        .filter((record) => record.table === "users")
        .map((record) => record.id);
      if (!ownedUserIds.length) {
        throw new Error("INTEGRATION_FOREIGN_KEY_ORDER_UNSUPPORTED");
      }

      const userPlaceholders = ownedUserIds.map(() => "?").join(",");
      let references: SelfReferenceRow[];
      try {
        const [result] = await getVerifiedIntegrationDatabase().execute<SelfReferenceRow[]>(
          `SELECT id FROM users
           WHERE suspended_by IN (${userPlaceholders})
           LIMIT 1`,
          ownedUserIds,
        );
        references = result;
      } catch {
        throw new Error("INTEGRATION_SELF_REFERENCE_CHECK_FAILED");
      }
      if (references.length) {
        throw new Error("INTEGRATION_SELF_REFERENCE_REFERENCED");
      }
      continue;
    }

    const parents = parentsByChild.get(child);
    if (!parents) throw new Error("INTEGRATION_FOREIGN_KEY_METADATA_INVALID");
    if (!parents.has(parent)) {
      parents.add(parent);
      indegree.set(parent, (indegree.get(parent) ?? 0) + 1);
    }
  }

  const ready = tables.filter((table) => indegree.get(table) === 0);
  const order: CleanupTable[] = [];
  while (ready.length) {
    const child = ready.shift();
    if (!child) break;
    order.push(child);
    for (const parent of parentsByChild.get(child) ?? []) {
      const nextIndegree = (indegree.get(parent) ?? 0) - 1;
      indegree.set(parent, nextIndegree);
      if (nextIndegree === 0) ready.push(parent);
    }
  }

  if (order.length !== tables.length) {
    throw new Error("INTEGRATION_FOREIGN_KEY_ORDER_UNSUPPORTED");
  }
  return order;
}

async function deleteOwnedRecords(
  manifest: RunManifest,
  ownedRecordKeys: ReadonlySet<string>,
): Promise<void> {
  const pool = getVerifiedIntegrationDatabase();
  const ownedRecords = manifest.records.filter((record) =>
    record.state === "created" && ownedRecordKeys.has(`${record.table}\0${record.id}`),
  );
  const cleanupOrder = await resolveCleanupTableOrder(ownedRecords);

  for (const table of cleanupOrder) {
    const tableRecords = ownedRecords
      .filter((record) => record.table === table)
      .reverse();

    for (const record of tableRecords) {
      record.state = "deleting";
      await writeManifest(manifest);
      try {
        await pool.execute(`DELETE FROM \`${record.table}\` WHERE id=?`, [record.id]);
      } catch {
        record.state = "manual_review";
        manifest.state = "needs_manual_review";
        await writeManifest(manifest);
        throw new Error("INTEGRATION_TEST_DATA_NEEDS_MANUAL_REVIEW");
      }
      record.state = "deleted";
      await writeManifest(manifest);
    }
  }
}

export class IntegrationTestDataRegistry {
  #manifest: RunManifest;
  #createdRecordKeys = new Set<string>();
  #fixtureSequence = 0;
  #writeQueue: Promise<void> = Promise.resolve();

  private constructor(manifest: RunManifest) {
    this.#manifest = manifest;
  }

  static async create(): Promise<IntegrationTestDataRegistry> {
    getVerifiedIntegrationDatabase();
    const manifest: RunManifest = {
      version: 1,
      runId: randomUUID(),
      databaseName: INTEGRATION_DATABASE_NAME,
      startedAt: new Date().toISOString(),
      state: "active",
      records: [],
    };
    const registry = new IntegrationTestDataRegistry(manifest);
    await createManifest(manifest);
    activeRegistries.add(registry);
    return registry;
  }

  get runId(): string {
    return this.#manifest.runId;
  }

  nextFixtureKey(prefix: string): string {
    if (!/^[a-z0-9_-]{1,24}$/i.test(prefix)) {
      throw new Error("INTEGRATION_FIXTURE_PREFIX_INVALID");
    }
    this.#fixtureSequence += 1;
    return `${prefix}-${this.runId}-${this.#fixtureSequence}`;
  }

  async insert(
    table: CleanupTable,
    values: Readonly<Record<string, InsertValue>>,
  ): Promise<string> {
    if (!isCleanupTable(table)) throw new Error("INTEGRATION_CLEANUP_TABLE_NOT_ALLOWED");
    const entries = Object.entries(values);
    if (!entries.length || entries.some(([column, value]) =>
      column === "id" ||
      !/^[a-z][a-z0-9_]*$/i.test(column) ||
      value === undefined
    )) {
      throw new Error("INTEGRATION_INSERT_COLUMNS_INVALID");
    }

    let id = randomUUID();
    while (this.#manifest.records.some((record) => record.id === id)) {
      id = randomUUID();
    }
    const record: OwnedRecord = { table, id, state: "planned" };
    this.#manifest.records.push(record);
    await this.persistManifest();

    const columns = ["id", ...entries.map(([column]) => column)];
    const placeholders = columns.map(() => "?").join(",");
    const query = `INSERT INTO \`${table}\` (${columns.map((column) => `\`${column}\``).join(",")}) VALUES (${placeholders})`;

    let result: ResultSetHeader;
    try {
      [result] = await getVerifiedIntegrationDatabase().execute<ResultSetHeader>(
        query,
        [id, ...entries.map(([, value]) => value)],
      );
    } catch {
      throw new Error("INTEGRATION_TEST_INSERT_NEEDS_MANUAL_REVIEW");
    }
    if (result.affectedRows !== 1) {
      throw new Error("INTEGRATION_TEST_INSERT_NEEDS_MANUAL_REVIEW");
    }

    record.state = "created";
    this.#createdRecordKeys.add(`${table}\0${id}`);
    await this.persistManifest();
    return id;
  }

  async cleanup(): Promise<void> {
    const pendingRecords = this.#manifest.records.filter((record) => record.state === "planned");
    for (const record of pendingRecords) record.state = "manual_review";
    if (pendingRecords.length) {
      this.#manifest.state = "needs_manual_review";
      await this.persistManifest();
    }

    try {
      await this.#writeQueue;
      await deleteOwnedRecords(this.#manifest, this.#createdRecordKeys);
      if (pendingRecords.length) {
        throw new Error("INTEGRATION_TEST_DATA_NEEDS_MANUAL_REVIEW");
      }
      this.#manifest.state = "cleaned";
      await this.persistManifest();
      activeRegistries.delete(this);
    } catch (error) {
      if (this.#manifest.state !== "needs_manual_review") {
        this.#manifest.state = "cleanup_failed";
      }
      await this.persistManifest();
      throw error;
    }
  }

  private persistManifest(): Promise<void> {
    const write = this.#writeQueue.then(() => writeManifest(this.#manifest));
    this.#writeQueue = write.catch(() => undefined);
    return write;
  }
}

export async function cleanupActiveIntegrationTestData(): Promise<void> {
  const registries = [...activeRegistries].reverse();
  let failed = false;
  for (const registry of registries) {
    try {
      await registry.cleanup();
    } catch {
      failed = true;
    }
  }
  if (failed) throw new Error("INTEGRATION_TEST_DATA_NEEDS_MANUAL_REVIEW");
}

export type StaleIntegrationRun = {
  runId: string;
  startedAt: string;
  state: RunState;
  recordCount: number;
  needsManualReview: true;
  records: Array<Pick<OwnedRecord, "table" | "id" | "state">>;
};

export async function findStaleIntegrationRuns(
  olderThanMs = DEFAULT_STALE_AGE_MS,
): Promise<StaleIntegrationRun[]> {
  if (!Number.isSafeInteger(olderThanMs) || olderThanMs < 0) {
    throw new Error("INTEGRATION_STALE_AGE_INVALID");
  }
  let names: string[];
  try {
    names = await readdir(RUN_DIRECTORY);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return [];
    throw new Error("INTEGRATION_RUN_MANIFEST_READ_FAILED");
  }

  const staleRuns: StaleIntegrationRun[] = [];
  for (const name of names.filter((entry) => /^[0-9a-f-]{36}\.json$/i.test(entry))) {
    const runId = name.slice(0, -5);
    const manifest = await readManifest(runId);
    if (manifest.state === "cleaned") continue;
    if (Date.now() - Date.parse(manifest.startedAt) >= olderThanMs) {
      staleRuns.push({
        runId,
        startedAt: manifest.startedAt,
        state: manifest.state,
        recordCount: manifest.records.length,
        needsManualReview: true,
        records: manifest.records.map(({ table, id, state }) => ({ table, id, state })),
      });
    }
  }
  return staleRuns;
}
