"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

type Profile = { username: string; displayName: string; role: string };

export default function ProfilePage() {
  const router = useRouter();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [message, setMessage] = useState("กำลังโหลดข้อมูลบัญชี…");
  const [busy, setBusy] = useState(false);

  async function logout() {
    try {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error("ออกจากระบบไม่สำเร็จ");
      router.replace("/login");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "ออกจากระบบไม่สำเร็จ");
    }
  }

  async function updateProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const currentPassword = String(form.get("currentPassword") || "");
    const newPassword = String(form.get("newPassword") || "");
    const confirmation = String(form.get("passwordConfirmation") || "");
    if ((currentPassword || newPassword || confirmation) && newPassword !== confirmation) {
      setMessage("รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: form.get("displayName"), currentPassword, newPassword }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "บันทึกโปรไฟล์ไม่สำเร็จ");
      if (data.passwordChanged) {
        router.replace("/login?passwordChanged=1");
        router.refresh();
        return;
      }
      setProfile((value) => value ? { ...value, displayName: String(form.get("displayName")) } : value);
      setMessage("บันทึกโปรไฟล์แล้ว");
      formElement.reset();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "บันทึกโปรไฟล์ไม่สำเร็จ");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    async function loadProfile() {
      try {
        const response = await fetch("/api/auth/session", { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "โหลดข้อมูลบัญชีไม่สำเร็จ");
        setProfile(data.user);
        setMessage(data.user ? "" : "ยังไม่ได้เข้าสู่ระบบ");
      } catch (error) {
        if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : "โหลดข้อมูลบัญชีไม่สำเร็จ");
      }
    }
    void loadProfile();
    return () => controller.abort();
  }, []);

  return (
    <main className="simple-page">
      <Link href="/" className="simple-back">← กลับหน้าแรก</Link>
      <h1>โปรไฟล์</h1>
      {profile ? (
        <section className="simple-state">
          <strong>{profile.displayName}</strong>
          <span>ชื่อผู้ใช้: {profile.username}</span>
          <span>บทบาท: {profile.role}</span>
          <form className="a-form" onSubmit={updateProfile}>
            <div className="a-field"><label htmlFor="profile-display-name">ชื่อที่แสดง</label><input className="form-control" id="profile-display-name" name="displayName" defaultValue={profile.displayName} required maxLength={160} /></div>
            <div className="a-field"><label htmlFor="profile-current-password">รหัสผ่านปัจจุบัน (กรอกเมื่อต้องการเปลี่ยนรหัสผ่าน)</label><input className="form-control" id="profile-current-password" name="currentPassword" type="password" autoComplete="current-password" /></div>
            <div className="a-field"><label htmlFor="profile-new-password">รหัสผ่านใหม่ (อย่างน้อย 12 ตัวอักษร)</label><input className="form-control" id="profile-new-password" name="newPassword" type="password" autoComplete="new-password" minLength={12} maxLength={256} /></div>
            <div className="a-field"><label htmlFor="profile-password-confirmation">ยืนยันรหัสผ่านใหม่</label><input className="form-control" id="profile-password-confirmation" name="passwordConfirmation" type="password" autoComplete="new-password" minLength={12} maxLength={256} /></div>
            <button type="submit" disabled={busy}>{busy ? "กำลังบันทึก…" : "บันทึกโปรไฟล์"}</button>
          </form>
          {message && <span role={message.includes("ไม่") ? "alert" : "status"}>{message}</span>}
          {profile.role === "admin" && <><Link href="/staff">จัดการพนักงาน</Link><Link href="/staff/permissions">จัดการสิทธิ์</Link></>}
          <button type="button" onClick={logout}>ออกจากระบบ</button>
        </section>
      ) : (
        <section className="simple-state"><strong>{message}</strong><Link href="/login">ไปหน้าเข้าสู่ระบบ</Link></section>
      )}
    </main>
  );
}
