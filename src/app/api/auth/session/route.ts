// ไฟล์นี้ส่งข้อมูลผู้ใช้ปัจจุบันและสิทธิ์กลับไปให้หน้าเว็บเอาไปแสดง
// และสร้าง CSRF cookie ให้ถ้ายังไม่มี เพื่อให้หน้าเว็บส่ง token ได้
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getUserPermissions } from "@/lib/permissions";
import { generateCsrfToken, getCsrfCookie, setCsrfCookie } from "@/lib/csrf";

export async function GET() {
  try {
    // เตรียม CSRF cookie ก่อน กันไม่ให้หน้าเว็บส่งคำขอมา�-origins อื่น
    if (!(await getCsrfCookie())) {
      await setCsrfCookie(generateCsrfToken());
    }
    const user = await getCurrentUser();
    const permissions = user ? await getUserPermissions(user.id) : [];
    return NextResponse.json({ user, permissions });
  } catch {
    return NextResponse.json({ error: "ยังไม่ได้เชื่อมต่อฐานข้อมูล TiDB" }, { status: 503 });
  }
}
