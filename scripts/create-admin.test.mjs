import { scryptSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  createAccount,
  getIntegrationDatabaseEnvironment,
  parseCliOptions,
  validateAccountInput,
} from "./create-admin.mjs";

const validInput = {
  username: "test.user",
  email: "Test.User@example.com",
  displayName: "Test User",
  password: "AsecurePass12345",
  confirmation: "AsecurePass12345",
  roleCode: "user",
};

describe("create-admin CLI validation", () => {
  it.each(["admin", "store", "user", "head_technician", "technician", "intern"])(
    "accepts the %s role option",
    (roleCode) => {
      expect(parseCliOptions(["--role", roleCode])).toEqual({ roleCode, showHelp: false });
    },
  );

  it("defaults to User and rejects unknown options or roles", () => {
    expect(parseCliOptions([])).toEqual({ roleCode: "user", showHelp: false });
    expect(() => parseCliOptions(["--role", "unknown"])).toThrow("Unsupported role.");
    expect(parseCliOptions(["--role=user"])).toEqual({ roleCode: "user", showHelp: false });
    expect(parseCliOptions(["--role", "admin", "--role", "technician"])).toEqual({
      roleCode: "technician",
      showHelp: false,
    });
    expect(() => parseCliOptions(["--password", "secret"])).toThrow("Unsupported command option.");
  });

  it("normalizes email and validates required fields", () => {
    expect(validateAccountInput(validInput)).toMatchObject({
      username: "test.user",
      email: "test.user@example.com",
      roleCode: "user",
    });
    expect(() => validateAccountInput({ ...validInput, roleCode: "unknown" })).toThrow("Unsupported role.");
  });

  it.each([8, 12, 16])("accepts a %i-character password", length => {
    const password = "x".repeat(length);
    expect(validateAccountInput({ ...validInput, password, confirmation: password }).password).toBe(password);
  });

  it.each([7, 17])("rejects a %i-character password", length => {
    const password = "x".repeat(length);
    expect(() => validateAccountInput({ ...validInput, password, confirmation: password }))
      .toThrow("Password must contain 8-16 characters.");
  });

  it("rejects a mismatched password confirmation", () => {
    expect(() => validateAccountInput({ ...validInput, confirmation: "different-password" }))
      .toThrow("Passwords do not match.");
  });

  it("ignores normal production database variables and requires the integration target", () => {
    expect(() => getIntegrationDatabaseEnvironment({
      NODE_ENV: "production",
      DATABASE_NAME: "roainstall",
    })).toThrow("INTEGRATION_DATABASE_SSL_VERIFICATION_REQUIRED");
    expect(() => getIntegrationDatabaseEnvironment({
      INTEGRATION_DATABASE_SSL_MODE: "verify",
      INTEGRATION_DATABASE_HOST: "db.example",
      INTEGRATION_DATABASE_PORT: "4000",
      INTEGRATION_DATABASE_USER: "integration",
      INTEGRATION_DATABASE_PASSWORD: "not-logged",
      INTEGRATION_DATABASE_NAME: "production",
    })).toThrow("INTEGRATION_DATABASE_TARGET_REJECTED");
  });
});

describe("createAccount", () => {
  it("inserts the selected role with a scrypt hash and never stores the raw password", async () => {
    const execute = vi.fn(async (query) => {
      if (query.includes("FROM roles")) return [[{ id: "role-user" }], []];
      if (query.includes("WHERE username = ? OR email = ?")) return [[], []];
      return [{ affectedRows: 1 }, []];
    });
    const connection = {
      beginTransaction: vi.fn(),
      execute,
      commit: vi.fn(),
      rollback: vi.fn(),
      release: vi.fn(),
    };

    await createAccount({ getConnection: vi.fn().mockResolvedValue(connection) }, {
      ...validInput,
      email: validInput.email.toLowerCase(),
    });

    const [insertQuery, insertValues] = execute.mock.calls.find(([query]) =>
      query.includes("INSERT INTO users"),
    );
    expect(insertQuery).toContain("password_hash");
    const [algorithm, salt, digest] = insertValues[4].split("$");
    expect(algorithm).toBe("scrypt");
    expect(digest).toBe(scryptSync(validInput.password, salt, 64).toString("hex"));
    expect(insertValues[4]).not.toBe(validInput.password);
    expect(insertValues[5]).toBe("role-user");
    expect(JSON.stringify(execute.mock.calls)).not.toContain(validInput.password);
    expect(connection.commit).toHaveBeenCalledOnce();
    expect(connection.rollback).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledOnce();
  });

  it("cancels duplicate email or username without inserting a second account", async () => {
    const execute = vi.fn(async (query) => {
      if (query.includes("FROM roles")) return [[{ id: "role-user" }], []];
      if (query.includes("WHERE username = ? OR email = ?")) return [[{ id: "existing" }], []];
      return [{ affectedRows: 1 }, []];
    });
    const connection = {
      beginTransaction: vi.fn(),
      execute,
      commit: vi.fn(),
      rollback: vi.fn(),
      release: vi.fn(),
    };

    await expect(createAccount({ getConnection: vi.fn().mockResolvedValue(connection) }, {
      ...validateAccountInput(validInput),
    })).rejects.toThrow("Username or email already exists.");

    expect(execute.mock.calls.some(([query]) => query.includes("INSERT INTO users"))).toBe(false);
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.rollback).toHaveBeenCalledOnce();
    expect(connection.release).toHaveBeenCalledOnce();
  });
});
