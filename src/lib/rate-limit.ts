// ไฟล์นี้จำกัดจำนวนครั้งที่ล็อกอินได้ เพื่อกันการเดารหัสผ่านซ้ำ ๆ
// ถ้าผิดหลายครั้งก็จะล็อกไว้สักพักก่อนให้ลองใหม่
import "server-only";
import { createHmac } from "node:crypto";
import { getDatabase } from "./db";

export function getRateLimitKey(request: Request, scope: string, identifier: string): string {
  const secret = process.env.AUTH_SECRET || "development-only-login-throttle-key";
  const forwardedFor = request.headers.get("x-forwarded-for")?.trim();
  const address = forwardedFor
    ? forwardedFor.split(",")[0].trim()
    : request.headers.get("x-real-ip")?.trim() || "unknown";
  return createHmac("sha256", secret)
    .update(`${scope}\0${identifier.toLowerCase()}\0${address}`)
    .digest("hex");
}

export async function isRateLimited(key: string): Promise<boolean> {
  const db = getDatabase();
  if (Math.random() < 0.01) {
    await db.execute(
      "DELETE FROM login_attempts WHERE window_started_at < UTC_TIMESTAMP(3) - INTERVAL 1 DAY AND (locked_until IS NULL OR locked_until < UTC_TIMESTAMP(3))",
    );
  }
  const [rows] = await db.execute(
    "SELECT locked_until > UTC_TIMESTAMP(3) AS locked FROM login_attempts WHERE key_hash=? LIMIT 1",
    [key],
  );
  return (rows as { locked: number }[])[0]?.locked === 1;
}

export async function recordFailedAttempt(key: string, maxAttempts = 5): Promise<void> {
  await getDatabase().execute(
    `INSERT INTO login_attempts (key_hash,attempts,window_started_at,locked_until)
     VALUES (?,1,UTC_TIMESTAMP(3),NULL)
     ON DUPLICATE KEY UPDATE
       attempts=IF(window_started_at < UTC_TIMESTAMP(3) - INTERVAL 15 MINUTE,1,attempts+1),
       locked_until=IF(attempts >= ?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 15 MINUTE),locked_until),
       window_started_at=IF(window_started_at < UTC_TIMESTAMP(3) - INTERVAL 15 MINUTE,UTC_TIMESTAMP(3),window_started_at)`,
    [key, maxAttempts],
  );
}

export async function clearFailedAttempts(key: string): Promise<void> {
  await getDatabase().execute("DELETE FROM login_attempts WHERE key_hash=?", [key]);
}
