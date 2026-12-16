import { createHash, timingSafeEqual } from "node:crypto";
import mysql from "mysql2/promise";
import { NextResponse } from "next/server";
import { getDatabaseConfig } from "@/lib/database-config.mjs";

const PREVIEW_BRANCH = "preview/c80dc8e";
const ALLOWED_DATABASE_HOST = "gateway01.ap-southeast-1.prod.aws.tidbcloud.com";
const ALLOWED_DATABASE_PORT = 4000;
const ALLOWED_DATABASE_NAME = "roainstall";
const DATABASE_TARGET_QUERY =
  "SELECT DATABASE() AS database_name, @@hostname AS server_hostname, @@port AS server_port, VERSION() AS database_version";
const responseHeaders = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
};

type DatabaseTargetRow = {
  database_name: string;
  server_hostname: string;
  server_port: number | string;
  database_version: string;
};

function notFound() {
  return NextResponse.json({ error: "Not Found" }, { status: 404, headers: responseHeaders });
}

function unavailable() {
  return NextResponse.json(
    { error: "Database diagnostic unavailable" },
    { status: 503, headers: responseHeaders },
  );
}

function matchesDiagnosticSecret(expected: string, supplied: string): boolean {
  const expectedHash = createHash("sha256").update(expected).digest();
  const suppliedHash = createHash("sha256").update(supplied).digest();
  return timingSafeEqual(expectedHash, suppliedHash) && expected.length > 0 && supplied.length > 0;
}

export async function GET(request: Request) {
  const suppliedSecret = request.headers.get("authorization")?.match(/^Bearer ([^\s]+)$/i)?.[1] ?? "";

  if (process.env.VERCEL_ENV !== "preview" ||
      process.env.VERCEL_GIT_COMMIT_REF !== PREVIEW_BRANCH) {
    return notFound();
  }

  const expectedSecret = process.env.PREVIEW_DIAGNOSTIC_SECRET ?? "";
  if (!matchesDiagnosticSecret(expectedSecret, suppliedSecret)) {
    return notFound();
  }

  if (!process.env.DATABASE_URL) return unavailable();

  let config: ReturnType<typeof getDatabaseConfig>;
  try {
    config = getDatabaseConfig();
  } catch {
    return unavailable();
  }

  const configuredHost = config.host;
  const configuredPort = config.port;
  const configuredDatabase = config.database;
  if (typeof configuredHost !== "string" ||
      typeof configuredPort !== "number" ||
      typeof config.user !== "string" ||
      typeof config.password !== "string" ||
      typeof configuredDatabase !== "string") {
    return unavailable();
  }

  if (configuredHost.toLowerCase() !== ALLOWED_DATABASE_HOST ||
      configuredPort !== ALLOWED_DATABASE_PORT ||
      configuredDatabase.toLowerCase() !== ALLOWED_DATABASE_NAME) {
    return notFound();
  }

  try {
    const connection = await mysql.createConnection({
      host: configuredHost,
      port: configuredPort,
      user: config.user,
      password: config.password,
      database: configuredDatabase,
      ssl: config.ssl,
      timezone: config.timezone,
      dateStrings: config.dateStrings,
      connectTimeout: 5000,
    });

    try {
      const [rows] = await connection.execute(DATABASE_TARGET_QUERY);
      const target = (rows as DatabaseTargetRow[])[0];
      if (!target) return unavailable();

      return NextResponse.json({
        environment: process.env.VERCEL_ENV,
        git_branch: process.env.VERCEL_GIT_COMMIT_REF,
        configured_host: configuredHost,
        configured_port: configuredPort,
        configured_database: configuredDatabase,
        actual_database: target.database_name,
        server_hostname: target.server_hostname,
        server_port: Number(target.server_port),
        database_version: target.database_version,
      }, { headers: responseHeaders });
    } finally {
      await connection.end();
    }
  } catch {
    return unavailable();
  }
}
