// ไฟล์นี้จัดการโปรไฟล์ผู้ใช้ เช่น เปลี่ยนชื่อที่แสดง รูปโปรไฟล์ และรหัสผ่าน
import { NextResponse } from "next/server";
import { destroySession, getCurrentUser, hashPassword, verifyPassword } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { readJsonObject } from "@/lib/request";
import { writeAuditLog } from "@/lib/audit";
import { validateCsrfToken } from "@/lib/csrf";
import { getRateLimitKey, runRateLimitedAttemptInTransaction } from "@/lib/rate-limit";

const AVATAR_LIMIT = 2 * 1024 * 1024;
const AVATAR_BASE64_LIMIT = 4 * Math.ceil(AVATAR_LIMIT / 3);

async function updateProfile(request: Request) {
  try {
    const actor = await getCurrentUser();
    if (!actor) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    if (actor.role === "intern") {
      return NextResponse.json({ error: "Intern ไม่สามารถแก้ไขข้อมูลได้" }, { status: 403 });
    }
    const body = await readJsonObject(request);
    if (!body) return NextResponse.json({ error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });

    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    const displayNameSpecified = body.displayName !== undefined || body.firstName !== undefined || body.lastName !== undefined;
    const firstName = typeof body.firstName === "string" ? body.firstName.trim() : "";
    const lastName = typeof body.lastName === "string" ? body.lastName.trim() : "";
    const displayName = displayNameSpecified
      ? typeof body.displayName === "string" ? body.displayName.trim() : `${firstName} ${lastName}`.trim()
      : undefined;
    const email = body.email === undefined
      ? undefined
      : typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const phone = body.phone === undefined
      ? undefined
      : typeof body.phone === "string" ? body.phone.trim() || null : "";
    const avatar = typeof body.avatar === "string" ? body.avatar : undefined;
    const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
    const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
    const passwordChange = newPassword.length > 0;
    if ((displayName !== undefined && (!displayName || displayName.length > 160)) ||
        (email !== undefined && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) ||
        (phone !== undefined && (typeof phone !== "string" || phone.length > 30 || !/^[0-9+(). -]*$/.test(phone))) ||
        (passwordChange && (!currentPassword || newPassword.length < 8 || newPassword.length > 16)) ||
        (displayName === undefined && email === undefined && phone === undefined && avatar === undefined && !passwordChange)) {
      return NextResponse.json({ error: "กรุณาตรวจสอบชื่อที่แสดงและรหัสผ่านใหม่ต้องมีความยาว 8–16 ตัวอักษร" }, { status: 400 });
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
      const [rows] = await connection.execute(
        `SELECT password_hash AS passwordHash,email,phone FROM users
         WHERE id=? AND is_active=1 AND suspended_at IS NULL AND deleted_at IS NULL FOR UPDATE`,
        [actor.id],
      );
      const account = (rows as { passwordHash: string; email: string; phone: string | null }[])[0];
      if (!account) {
        await connection.rollback();
        return NextResponse.json({ error: "ไม่พบบัญชีที่ใช้งาน" }, { status: 404 });
      }
      const emailChanged = email !== undefined && email !== account.email;
      const phoneChanged = phone !== undefined && phone !== account.phone;
      const contactChanged = emailChanged || phoneChanged;
      if (contactChanged && !currentPassword) {
        await connection.rollback();
        return NextResponse.json({ error: "กรุณายืนยันรหัสผ่านปัจจุบันก่อนเปลี่ยนอีเมลหรือเบอร์โทรศัพท์" }, { status: 400 });
      }
      if (passwordChange || contactChanged) {
        const rateKey = getRateLimitKey("profile-password", actor.id);
        const passwordAttempt = await runRateLimitedAttemptInTransaction(
          connection,
          [{
            key: rateKey,
            maxAttempts: 5,
            scope: "email",
            bucketScope: "account",
          }],
          async () => (await verifyPassword(currentPassword, account.passwordHash)) ? account : null,
          { emailAttempted: rateKey },
          "profile_password_failed",
        );
        if (passwordAttempt.status === "limited") {
          await connection.rollback();
          return NextResponse.json({ error: "ทายรหัสผ่านผิดหลายครั้ง กรุณารอ 15 นาทีแล้วลองใหม่" }, { status: 429, headers: { "Retry-After": "900" } });
        }
        if (passwordAttempt.status === "invalid") {
          await connection.commit();
          return NextResponse.json({ error: "รหัสผ่านปัจจุบันไม่ถูกต้อง" }, { status: 401 });
        }
      }
      const updates: string[] = [];
      const values: (string | null)[] = [];
      if (displayName !== undefined) {
        updates.push("display_name=?");
        values.push(displayName);
      }
      if (emailChanged) {
        updates.push("email=?");
        values.push(email!);
        updates.push("email_verified_at=NULL");
      }
      if (phoneChanged) {
        updates.push("phone=?");
        values.push(phone ?? null);
      }
      if (passwordChange) {
        const passwordHash = await hashPassword(newPassword);
        updates.push("password_hash=?");
        values.push(passwordHash);
      }
      if (avatar !== undefined) {
        updates.push("avatar=?");
        values.push(avatar);
      }
      if (!updates.length) {
        await connection.rollback();
        return NextResponse.json({ ok: true, passwordChanged: false });
      }
      values.push(actor.id);
      await connection.execute(`UPDATE users SET ${updates.join(",")} WHERE id=?`, values);
      if (passwordChange) {
        await connection.execute("UPDATE auth_sessions SET revoked_at=UTC_TIMESTAMP(3) WHERE user_id=? AND revoked_at IS NULL", [actor.id]);
      }
      await writeAuditLog(connection, actor.id, passwordChange ? "profile.password_changed" : "profile.updated", "user", actor.id, {
        passwordChanged: passwordChange,
        emailChanged,
        phoneChanged,
        avatarChanged: !!avatar,
      });
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }

    if (passwordChange) await destroySession();
    return NextResponse.json({ ok: true, passwordChanged: passwordChange });
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? error.code : "UNKNOWN";
    if (code === "ER_DUP_ENTRY") {
      return NextResponse.json({ error: "อีเมลนี้ถูกใช้งานแล้ว" }, { status: 409 });
    }
    console.error("[api/profile] update failed", {
      name: error instanceof Error ? error.name : "UnknownError",
      code,
    });
    return NextResponse.json({ error: "ไม่สามารถบันทึกข้อมูลโปรไฟล์ได้" }, { status: 503 });
  }
}

export async function PATCH(request: Request) {
  return updateProfile(request);
}

export async function PUT(request: Request) {
  return updateProfile(request);
}
