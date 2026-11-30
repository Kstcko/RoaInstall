"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";

type StaffMember = {
  id: string;
  username: string;
  email: string;
  displayName: string;
  role: string;
  roleName: string;
  active: number | boolean;
  lastLoginAt: string | null;
};
type Role = { code: string; name: string };

export default function StaffPage() {
  const [users, setUsers] = useState<StaffMember[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [message, setMessage] = useState("กำลังโหลดข้อมูลพนักงาน…");
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [resetBusyId, setResetBusyId] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function loadStaff() {
      try {
        const response = await fetch("/api/staff/users", { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "โหลดข้อมูลพนักงานไม่สำเร็จ");
        setUsers(data.users);
        setRoles(data.roles);
        setMessage(data.users.length ? "" : "ยังไม่มีบัญชีผู้ใช้");
      } catch (error) {
        if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : "โหลดข้อมูลพนักงานไม่สำเร็จ");
      }
    }
    void loadStaff();
    return () => controller.abort();
  }, [reload]);

  async function createUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    if (form.get("password") !== form.get("passwordConfirmation")) {
      setMessage("รหัสผ่านทั้งสองช่องไม่ตรงกัน");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/staff/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: form.get("username"),
          email: form.get("email"),
          displayName: form.get("displayName"),
          role: form.get("role"),
          password: form.get("password"),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "สร้างบัญชีไม่สำเร็จ");
      formElement.reset();
      setMessage("สร้างบัญชีเรียบร้อยแล้ว โปรดส่งรหัสเริ่มต้นให้ผู้ใช้ผ่านช่องทางที่ปลอดภัย");
      setReload((value) => value + 1);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "สร้างบัญชีไม่สำเร็จ");
    } finally {
      setBusy(false);
    }
  }

  async function updateUser(user: StaffMember, changes: { role?: string; active?: boolean; displayName?: string; email?: string }): Promise<boolean> {
    setBusyId(user.id);
    setMessage("");
    try {
      const response = await fetch(`/api/staff/users/${user.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(changes),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "บันทึกการเปลี่ยนแปลงไม่สำเร็จ");
      setMessage("บันทึกการเปลี่ยนแปลงแล้ว");
      setReload((value) => value + 1);
      return true;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "บันทึกการเปลี่ยนแปลงไม่สำเร็จ");
      return false;
    } finally {
      setBusyId("");
    }
  }

  async function sendResetLink(user: StaffMember) {
    setResetBusyId(user.id);
    setMessage("");
    try {
      const response = await fetch(`/api/staff/users/${user.id}/password-reset`, { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "ส่งลิงก์ตั้งรหัสผ่านไม่สำเร็จ");
      setMessage(`ส่งลิงก์ตั้งรหัสผ่านไปยังอีเมลของ ${user.displayName} แล้ว`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "ส่งลิงก์ตั้งรหัสผ่านไม่สำเร็จ");
    } finally {
      setResetBusyId("");
    }
  }

  return (
    <main className="st-page">
      <section className="st-shell">
        <header className="st-head">
          <Link className="st-back" href="/profile">← กลับหน้าโปรไฟล์</Link>
          <p className="st-eyebrow">INSTALL · ADMINISTRATION</p>
          <h1>จัดการบัญชีพนักงาน</h1>
          <p className="st-sub">สร้างบัญชี ปรับบทบาท และเปิดหรือปิดบัญชีผู้ใช้</p>
        </header>

        <section className="st-list">
          <h2>สร้างบัญชี</h2>
          <form className="a-form" onSubmit={createUser}>
            <div className="a-field"><label htmlFor="displayName">ชื่อที่แสดง</label><input className="form-control" id="displayName" name="displayName" required maxLength={160} /></div>
            <div className="a-field"><label htmlFor="username">ชื่อผู้ใช้</label><input className="form-control" id="username" name="username" required minLength={3} maxLength={80} pattern="[a-zA-Z0-9._-]+" autoComplete="off" /></div>
            <div className="a-field"><label htmlFor="email">อีเมล</label><input className="form-control" id="email" name="email" type="email" required maxLength={254} autoComplete="email" /></div>
            <div className="a-field"><label htmlFor="role">บทบาท</label><select className="form-control" id="role" name="role" required>{roles.map((role) => <option key={role.code} value={role.code}>{role.name}</option>)}</select></div>
            <div className="a-field"><label htmlFor="password">รหัสผ่านเริ่มต้น (อย่างน้อย 12 ตัวอักษร)</label><input className="form-control" id="password" name="password" type="password" required minLength={12} maxLength={256} autoComplete="new-password" /></div>
            <div className="a-field"><label htmlFor="passwordConfirmation">ยืนยันรหัสผ่านเริ่มต้น</label><input className="form-control" id="passwordConfirmation" name="passwordConfirmation" type="password" required minLength={12} maxLength={256} autoComplete="new-password" /></div>
            <button className="btn btn-primary a-submit" type="submit" disabled={busy || !roles.length}>{busy ? "กำลังสร้างบัญชี…" : "สร้างบัญชี"}</button>
          </form>
        </section>

        <section className="st-list">
          <h2>บัญชีในระบบ</h2>
          {users.length ? (
            <div className="s-table-box">
              <table className="s-table">
                <thead><tr><th>ชื่อ</th><th>ชื่อผู้ใช้</th><th>อีเมล</th><th>บทบาท</th><th>สถานะ</th><th>จัดการ</th></tr></thead>
                <tbody>{users.map((user) => (
                  <tr key={user.id}>
                    <td><input className="form-control" aria-label={`ชื่อที่แสดง ${user.displayName}`} defaultValue={user.displayName} form={`staff-update-${user.id}`} name="displayName" required maxLength={160} /></td><td>{user.username}</td><td><input className="form-control" aria-label={`อีเมล ${user.displayName}`} defaultValue={user.email} form={`staff-update-${user.id}`} name="email" type="email" required maxLength={254} /></td>
                    <td>
                      <label className="visually-hidden" htmlFor={`role-${user.id}`}>บทบาทของ {user.displayName}</label>
                      <select id={`role-${user.id}`} defaultValue={user.role} disabled={busyId === user.id} onChange={async (event) => {
                        const select = event.currentTarget;
                        const saved = await updateUser(user, { role: select.value });
                        if (!saved) select.value = user.role;
                      }}>
                        {roles.map((role) => <option key={role.code} value={role.code}>{role.name}</option>)}
                      </select>
                    </td>
                    <td>{user.active ? "ใช้งาน" : "ปิดใช้งาน"}</td>
                    <td>
                      <form id={`staff-update-${user.id}`} onSubmit={(event) => {
                        event.preventDefault();
                        const form = new FormData(event.currentTarget);
                        void updateUser(user, { displayName: String(form.get("displayName")), email: String(form.get("email")) });
                      }}><button type="submit" disabled={busyId === user.id}>บันทึก</button></form>
                      <button type="button" disabled={resetBusyId === user.id} onClick={() => { if (window.confirm(`ส่งลิงก์ตั้งรหัสผ่านไปยังอีเมลของ ${user.displayName} หรือไม่?`)) void sendResetLink(user); }}>{resetBusyId === user.id ? "กำลังส่ง…" : "ส่งลิงก์ตั้งรหัสผ่าน"}</button>{" "}
                      <button type="button" disabled={busyId === user.id} onClick={() => {
                      const nextActive = !user.active;
                      if (!nextActive && !window.confirm(`ปิดบัญชี ${user.displayName} หรือไม่?`)) return;
                      void updateUser(user, { active: nextActive });
                    }}>{user.active ? "ปิดบัญชี" : "เปิดบัญชี"}</button></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : <p role="status">{message || "ยังไม่มีบัญชีผู้ใช้"}</p>}
        </section>
        {message && users.length > 0 && <p role="status">{message}</p>}
      </section>
    </main>
  );
}
