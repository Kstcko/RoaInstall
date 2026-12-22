import { expect, it } from "vitest";
import {
  getVerifiedIntegrationDatabase,
  INTEGRATION_DATABASE_NAME,
} from "./database";

it(`starts only after verifying ${INTEGRATION_DATABASE_NAME}`, () => {
  expect(getVerifiedIntegrationDatabase()).toBeDefined();
});
