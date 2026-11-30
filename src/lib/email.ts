// ไฟล์นี้เอาไว้ส่งอีเมลตั้งรหัสผ่านใหม่ผ่านบริการ Resend
import "server-only";

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]!);
}

export async function sendPasswordResetEmail(email: string, displayName: string, resetUrl: string): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;
  if (!apiKey || !from) throw new Error("EMAIL_NOT_CONFIGURED");

  const safeName = escapeHtml(displayName);
  const safeUrl = escapeHtml(resetUrl);
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [email],
      subject: "ตั้งรหัสผ่าน RoaInstall ใหม่",
      text: `สวัสดี ${displayName}\n\nใช้ลิงก์นี้เพื่อตั้งรหัสผ่านใหม่ (ลิงก์หมดอายุใน 30 นาที):\n${resetUrl}\n\nหากคุณไม่ได้ร้องขอ สามารถละเว้นอีเมลนี้ได้`,
      html: `<p>สวัสดี ${safeName}</p><p>กดลิงก์ด้านล่างเพื่อตั้งรหัสผ่านใหม่ ลิงก์หมดอายุใน 30 นาที</p><p><a href="${safeUrl}">ตั้งรหัสผ่านใหม่</a></p><p>หากคุณไม่ได้ร้องขอ สามารถละเว้นอีเมลนี้ได้</p>`,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    console.error("[PASSWORD_RESET_EMAIL_FAILED]", { status: response.status });
    throw new Error("EMAIL_DELIVERY_FAILED");
  }
}
