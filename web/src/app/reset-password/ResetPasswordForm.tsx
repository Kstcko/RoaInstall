"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

export default function ResetPasswordForm({ token }: { token: string }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [requestSent, setRequestSent] = useState(false);
  const [complete, setComplete] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (token && form.get("password") !== form.get("passwordConfirmation")) {
      setMessage("รหัสผ่านทั้งสองช่องไม่ตรงกัน");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(
        token ? "/api/auth/password-reset/confirm" : "/api/auth/password-reset/request",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
            body: JSON.stringify(token
              ? { token, password: form.get("password") }
              : { email: form.get("email") }),
        },
      );
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "ทำรายการไม่สำเร็จ");
      if (token) setComplete(true);
      else setRequestSent(true);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "ทำรายการไม่สำเร็จ");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="a-page">
      <section className="a-box">
        <Link className="a-back" href="/login">← <span>กลับเข้าสู่ระบบ</span></Link>
        <h1>ตั้งรหัสผ่านใหม่</h1>
        {complete ? (
          <div className="a-sub" role="status">
            <p>ตั้งรหัสผ่านเรียบร้อยแล้ว ระบบออกจากระบบทุกอุปกรณ์เพื่อความปลอดภัย</p>
            <Link className="btn btn-primary a-submit" href="/login">ไปหน้าเข้าสู่ระบบ</Link>
          </div>
        ) : requestSent ? (
          <p className="a-sub" role="status">หากอีเมลนี้มีบัญชีอยู่ ระบบจะส่งลิงก์ตั้งรหัสผ่านให้ ลิงก์มีอายุ 30 นาที</p>
        ) : (
          <>
            <p className="a-sub">{token ? "ตั้งรหัสผ่านใหม่สำหรับบัญชีของคุณ" : "กรอกอีเมลที่ใช้กับบัญชี แล้วเราจะส่งลิงก์ตั้งรหัสผ่านให้"}</p>
            <form className="a-form" onSubmit={submit}>
              {token ? (
                <>
                  <div className="a-field">
                    <label htmlFor="password">รหัสผ่านใหม่ (อย่างน้อย 12 ตัวอักษร)</label>
                    <input className="form-control" id="password" name="password" type="password" autoComplete="new-password" required minLength={12} maxLength={256} />
                  </div>
                  <div className="a-field">
                    <label htmlFor="passwordConfirmation">ยืนยันรหัสผ่านใหม่</label>
                    <input className="form-control" id="passwordConfirmation" name="passwordConfirmation" type="password" autoComplete="new-password" required minLength={12} maxLength={256} />
                  </div>
                </>
              ) : (
                <div className="a-field">
                  <label htmlFor="email">อีเมล</label>
                  <input className="form-control" id="email" name="email" type="email" autoComplete="email" required maxLength={254} />
                </div>
              )}
              <button className="btn btn-primary a-submit" type="submit" disabled={busy}>
                {busy ? "กำลังดำเนินการ…" : token ? "บันทึกรหัสผ่านใหม่" : "ส่งลิงก์ตั้งรหัสผ่าน"}
              </button>
              {message && <p role="alert" className="a-error">{message}</p>}
            </form>
          </>
        )}
      </section>
    </main>
  );
}
