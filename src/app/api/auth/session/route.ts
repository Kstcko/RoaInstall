// ไฟล์นี้ส่งข้อมูลผู้ใช้ปัจจุบันและสิทธิ์กลับไปให้หน้าเว็บเอาไปแสดง
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getUserPermissions } from "@/lib/permissions";

export async function GET() {
  try {
    const user = await getCurrentUser();
    const permissions = user ? await getUserPermissions(user.id) : [];
    return NextResponse.json({ user, permissions });
  } catch {
    return NextResponse.json({ error: "ยังไม่ได้เชื่อมต่อฐานข้อมูล TiDB" }, { status: 503 });
  }
}
