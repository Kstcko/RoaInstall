// ไฟล์นี้เอาไว้ออกจากระบบ ลบ session และเคลียร์ cookie ที่เกี่ยวข้อง
import { NextResponse } from "next/server";
import { destroySession } from "@/lib/auth";
import { clearCsrfCookie, validateCsrfToken } from "@/lib/csrf";

export async function POST(request: Request) {
  try {
    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }
    await destroySession();
  } catch {
    // Always clear the browser cookie even if the database is unavailable.
  }
  await clearCsrfCookie();
  return NextResponse.json({ ok: true });
}
