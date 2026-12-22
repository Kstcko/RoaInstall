import { acquireIntegrationTestRunLock } from "./run-lock";

export default async function integrationGlobalSetup() {
  return acquireIntegrationTestRunLock();
}
