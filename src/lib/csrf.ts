// ไฟล์นี้จัดการ CSRF token เพื่อกันหน้าเว็บอื่นมาสั่งงานแทนเรา
// ถ้าไม่มี token หรือถูกไม่ตรงกันก็จะไม่ให้ทำรายการ
import "server-only";
import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";

const CSRF_COOKIE_NAME = "csrf_token";

export function generateCsrfToken(): string {
  return randomBytes(32).toString("base64url");
}

export async function setCsrfCookie(token: string): Promise<void> {
  (await cookies()).set(CSRF_COOKIE_NAME, token, {
    httpOnly: false,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 7,
  });
}

export async function getCsrfCookie(): Promise<string | undefined> {
  return (await cookies()).get(CSRF_COOKIE_NAME)?.value;
}

export async function clearCsrfCookie(): Promise<void> {
  (await cookies()).delete(CSRF_COOKIE_NAME);
}

export async function validateCsrfToken(request: Request): Promise<boolean> {
  const cookieToken = await getCsrfCookie();
  if (!cookieToken) return false;

  const headerToken = request.headers.get("x-csrf-token");
  if (!headerToken || headerToken !== cookieToken) {
    const bodyToken = await getCsrfTokenFromBody(request);
    if (!bodyToken || bodyToken !== cookieToken) return false;
  }

  return true;
}

async function getCsrfTokenFromBody(request: Request): Promise<string | undefined> {
  try {
    const clone = request.clone();
    const body = await clone.json();
    if (body && typeof body === "object" && "_csrf" in body) {
      return String(body._csrf);
    }
  } catch {
    // Body may not be JSON or may already be read
  }
  return undefined;
}

export { CSRF_COOKIE_NAME };
