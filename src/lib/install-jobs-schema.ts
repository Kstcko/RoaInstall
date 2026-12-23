import { getDatabase } from "@/lib/db";

export async function hasInstallJobCustomerNameColumn(): Promise<boolean> {
  const [rows] = await getDatabase().execute(
    `SELECT COLUMN_NAME
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA=DATABASE()
       AND TABLE_NAME='install_jobs'
       AND COLUMN_NAME='customer_name'
     LIMIT 1`,
  );
  return (rows as { COLUMN_NAME: string }[]).length > 0;
}
