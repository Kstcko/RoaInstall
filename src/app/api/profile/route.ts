// ไฟล์นี้จัดการโปรไฟล์ผู้ใช้ เช่น เปลี่ยนชื่อที่แสดง รูปโปรไฟล์ และรหัสผ่าน
import { NextResponse } from "next/server";
import { destroySession, getCurrentUser, hashPassword, verifyPassword } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { readJsonObject } from "@/lib/request";
import { writeAuditLog } from "@/lib/audit";
import { validateCsrfToken } from "@/lib/csrf";
import { clearFailedAttempts, getRateLimitKey, isRateLimited, recordFailedAttempt } from "@/lib/rate-limit";

const AVATAR_LIMIT = 2 * 1024 * 1024;
const AVATAR_BASE64_LIMIT = 4 * Math.ceil(AVATAR_LIMIT / 3);

async function updateProfile(request: Request) {
  try {
    const actor = await getCurrentUser();
    if (!actor) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    const body = await readJsonObject(request);
    if (!body) return NextResponse.json({ error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });

    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    const firstName = typeof body.firstName === "string" ? body.firstName.trim() : "";
    const lastName = typeof body.lastName === "string" ? body.lastName.trim() : "";
    const displayName = typeof body.displayName === "string" ? body.displayName.trim() : `${firstName} ${lastName}`.trim();
    const avatar = typeof body.avatar === "string" ? body.avatar : undefined;
    const avatarStyle = typeof body.avatarStyle === "string" ? body.avatarStyle : undefined;
    const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
    const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
    const passwordChange = currentPassword.length > 0 || newPassword.length > 0;
    if (!displayName || displayName.length > 160 || (passwordChange && (!currentPassword || newPassword.length < 12 || newPassword.length > 256))) {
      return NextResponse.json({ error: "กรุณาตรวจสอบชื่อที่แสดงและรหัสผ่าน (รหัสผ่านใหม่อย่างน้อย 12 ตัวอักษร)" }, { status: 400 });
    }
    if (avatar !== undefined) {
      const match = /^data:image\/(?:jpeg|png|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/.exec(avatar);
      if (!match || match[1].length > AVATAR_BASE64_LIMIT) {
        return NextResponse.json({ error: "รูปภาพไม่ถูกต้องหรือมีขนาดใหญ่เกินไป" }, { status: 400 });
      }
      const avatarBytes = Buffer.from(match[1], "base64");
      if (avatarBytes.byteLength > AVATAR_LIMIT || avatarBytes.toString("base64") !== match[1]) {
        return NextResponse.json({ error: "รูปภาพไม่ถูกต้องหรือมีขนาดใหญ่เกินไป" }, { status: 400 });
      }
    }

    const db = getDatabase();
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute("SELECT password_hash AS passwordHash FROM users WHERE id=? AND is_active=1 FOR UPDATE", [actor.id]);
      const account = (rows as { passwordHash: string }[])[0];
      if (!account) {
        await connection.rollback();
        return NextResponse.json({ error: "ไม่พบบัญชีที่ใช้งาน" }, { status: 404 });
      }
      if (passwordChange) {
        // จำกัดจำนวนครั้งที่ทายรหัสผ่านปัจจุบัน เพื่อกันการทายซ้ำ ๆ
        const rateKey = getRateLimitKey("profile-password", actor.id);
        if (await isRateLimited(rateKey)) {
          await connection.rollback();
          return NextResponse.json({ error: "ทายรหัสผ่านผิดหลายครั้ง กรุณารอ 15 นาทีแล้วลองใหม่" }, { status: 429, headers: { "Retry-After": "900" } });
        }
        if (!(await verifyPassword(currentPassword, account.passwordHash))) {
          await recordFailedAttempt(rateKey, 5);
          await connection.rollback();
          return NextResponse.json({ error: "รหัสผ่านปัจจุบันไม่ถูกต้อง" }, { status: 401 });
        }
        await clearFailedAttempts(rateKey);
      }
      const updates = ["display_name=?"];
      const values = [displayName];
      if (passwordChange) {
        const passwordHash = await hashPassword(newPassword);
        updates.push("password_hash=?");
        values.push(passwordHash);
      }
      if (avatar !== undefined) {
        updates.push("avatar=?");
        values.push(avatar);
      }
      if (avatarStyle !== undefined) {
        updates.push("avatar_style=?");
        values.push(avatarStyle);
      }
      values.push(actor.id);
      await connection.execute(`UPDATE users SET ${updates.join(",")} WHERE id=?`, values);
      if (passwordChange) {
        await connection.execute("UPDATE auth_sessions SET revoked_at=UTC_TIMESTAMP(3) WHERE user_id=? AND revoked_at IS NULL", [actor.id]);
      }
      await writeAuditLog(connection, actor.id, passwordChange ? "profile.password_changed" : "profile.updated", "user", actor.id, { passwordChanged: passwordChange, avatarChanged: !!avatar });
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }

    if (passwordChange) await destroySession();
    return NextResponse.json({ ok: true, passwordChanged: passwordChange });
  } catch {
    return NextResponse.json({ error: "ไม่สามารถบันทึกข้อมูลโปรไฟล์ได้" }, { status: 503 });
  }
}

export async function PATCH(request: Request) {
  return updateProfile(request);
}

export async function PUT(request: Request) {
  return updateProfile(request);
}
