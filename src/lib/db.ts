// ไฟล์นี้เอาไว้ต่อไปยังฐานข้อมูล TiDB และสร้าง connection pool ให้ใช้ร่วมกัน
import "server-only";
import type { Pool } from "mysql2/promise";
import { createDatabasePool, getDatabaseConfig } from "./database-config.mjs";

let pool: Pool | undefined;

export function isDatabaseConfigured(): boolean {
  try {
    getDatabaseConfig();
    return true;
  } catch (error) {
    if (error instanceof Error && error.message === "DATABASE_NOT_CONFIGURED") return false;
    throw error;
  }
}

export function getDatabase(): Pool {
  if (!pool) pool = createDatabasePool();
  return pool;
}
