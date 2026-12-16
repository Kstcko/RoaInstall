// ไฟล์นี้จัดการการเข้าสู่ระบบ เช่น เข้ารหัสรหัสผ่าน สร้างและลบ session
// และดึงข้อมูลผู้ใช้ที่กำลังล็อกอินอยู่
import "server-only";
import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { cookies } from "next/headers";
import { getDatabase } from "./db";

const scrypt = promisify(scryptCallback);
const COOKIE_NAME = "roainstall_session";
const SCRYPT_KEY_LENGTH = 64;
const DEFAULT_SESSION_TTL_HOURS = 24;
const MAX_SESSION_TTL_HOURS = 168;
const REMEMBER_SESSION_TTL_HOURS = MAX_SESSION_TTL_HOURS;

function sessionCookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge,
  };
}

export type AuthUser = {
  id: string;
  username: string;
  email: string;
  phone: string | null;
  displayName: string;
  firstName: string;
  lastName: string;
  avatar: string | null;
  avatarStyle: string | null;
  role: string;
};

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = (await scrypt(password, salt, SCRYPT_KEY_LENGTH)) as Buffer;
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const [algorithm, salt, digest] = encoded.split("$");
  if (algorithm !== "scrypt" || !salt || !digest || !/^[a-f0-9]{128}$/i.test(digest)) return false;
  const actual = (await scrypt(password, salt, SCRYPT_KEY_LENGTH)) as Buffer;
  return timingSafeEqual(actual, Buffer.from(digest, "hex"));
}

export async function createSession(userId: string, rememberMe = false): Promise<void> {
  const raw = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(raw).digest("hex");
  const configuredHours = Number(process.env.SESSION_TTL_HOURS || DEFAULT_SESSION_TTL_HOURS);
  if (!Number.isFinite(configuredHours)) throw new Error("SESSION_TTL_HOURS_INVALID");
  const requestedHours = rememberMe ? REMEMBER_SESSION_TTL_HOURS : Math.floor(configuredHours);
  const hours = Math.min(MAX_SESSION_TTL_HOURS, Math.max(1, requestedHours));
  await getDatabase().execute(
    "INSERT INTO auth_sessions (id,user_id,token_hash,expires_at) VALUES (?,?,?,DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? HOUR))",
    [randomUUID(), userId, tokenHash, hours],
  );
  (await cookies()).set(COOKIE_NAME, raw, sessionCookieOptions(hours * 60 * 60));
}

async function clearSessionCookie(): Promise<void> {
  (await cookies()).set(COOKIE_NAME, "", {
    ...sessionCookieOptions(0),
    expires: new Date(0),
  });
}

export async function getCurrentUser(): Promise<AuthUser | null> {
  const raw = (await cookies()).get(COOKIE_NAME)?.value;
  if (!raw) return null;

  const hash = createHash("sha256").update(raw).digest("hex");

  // ดึงข้อมูลผู้ใช้พร้อมชื่อ-นามสกุล รูปโปรไฟล์ และอีเมล
  // เพื่อให้หน้าเว็บฝั่ง client ได้ข้อมูลครบถ้วนในครั้งเดียว
  const [rows] = await getDatabase().execute(
    `SELECT u.id,u.username,u.email,u.phone,u.display_name AS displayName,
      u.avatar,NULL AS avatarStyle,r.code AS role
     FROM auth_sessions s
     JOIN users u ON u.id=s.user_id
     JOIN roles r ON r.id=u.role_id
     WHERE s.token_hash=?
       AND s.revoked_at IS NULL
       AND s.expires_at>UTC_TIMESTAMP(3)
       AND u.is_active=1
       AND u.suspended_at IS NULL
       AND u.deleted_at IS NULL
       AND r.is_active=1
     LIMIT 1`,
    [hash],
  );

  const row = (rows as Record<string, unknown>[])[0];
  if (!row) return null;

  // ฐานข้อมูลเก็บแค่ display_name (ไม่มีช่อง first/last แยก)
  // จึงคงชื่อเต็มไว้ใน displayName และให้ firstName เป็นชื่อเต็ม, lastName ว่าง
  // เพื่อไม่ให้หน้าเว็บแยกชื่อ-นามสกุลผิด ๆ จากรูปแบบเดิม
  const displayName = String(row.displayName || "");

  return {
    id: String(row.id),
    username: String(row.username),
    email: String(row.email || ""),
    phone: (row.phone as string | null) ?? null,
    displayName,
    firstName: displayName,
    lastName: "",
    avatar: (row.avatar as string | null) ?? null,
    avatarStyle: (row.avatarStyle as string | null) ?? "circle",
    role: String(row.role),
  };
}


export async function destroySession(): Promise<void> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(COOKIE_NAME)?.value;
  try {
    if (raw) {
      const hash = createHash("sha256").update(raw).digest("hex");
      await getDatabase().execute("UPDATE auth_sessions SET revoked_at=UTC_TIMESTAMP(3) WHERE token_hash=?", [hash]);
    }
  } finally {
    await clearSessionCookie();
  }
}
