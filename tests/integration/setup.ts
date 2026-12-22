import { afterAll, beforeAll, vi } from "vitest";
import { closeIntegrationDatabase, openVerifiedIntegrationDatabase } from "./database";
import { cleanupActiveIntegrationTestData } from "./test-data";

vi.mock("@/lib/db", async () => {
  const { getVerifiedIntegrationDatabase } = await import("./database");
  const getDatabase = () => getVerifiedIntegrationDatabase();

  return {
    getDatabase,
    isDatabaseConfigured: () => {
      getVerifiedIntegrationDatabase();
      return true;
    },
  };
});

beforeAll(async () => {
  await openVerifiedIntegrationDatabase();
}, 30_000);

afterAll(async () => {
  try {
    await cleanupActiveIntegrationTestData();
  } finally {
    await closeIntegrationDatabase();
  }
}, 30_000);
