// ไฟล์นี้เอาไว้ออกจากระบบ ลบ session และเคลียร์ cookie ที่เกี่ยวข้อง
import { NextResponse } from "next/server";
import { destroySession } from "@/lib/auth";
import { clearCsrfCookie, validateCsrfToken } from "@/lib/csrf";

export async function POST(request: Request) {
  if (!(await validateCsrfToken(request))) {
    return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
  }

  try {
    await destroySession();
  } catch (error) {
    console.error("[api/auth/logout] session revocation failed", error instanceof Error ? error.name : "UnknownError");
    await clearCsrfCookie();
    return NextResponse.json({ error: "ไม่สามารถออกจากระบบได้ กรุณาลองใหม่" }, { status: 503 });
  }

  await clearCsrfCookie();
  return NextResponse.json({ ok: true });
}
