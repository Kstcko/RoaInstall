"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

type Role = { code: string; name: string };
type Permission = { code: string; name: string };
type Grant = { roleCode: string; permissionCode: string; allowed: boolean | number };

export default function PermissionsPage() {
  const [roles, setRoles] = useState<Role[]>([]);
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [grants, setGrants] = useState<Record<string, string[]>>({});
  const [selectedRole, setSelectedRole] = useState("");
  const [message, setMessage] = useState("กำลังโหลดสิทธิ์…");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/staff/permissions", { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "โหลดสิทธิ์ไม่สำเร็จ");
        const matrix: Record<string, string[]> = {};
        for (const role of data.roles as Role[]) matrix[role.code] = [];
        for (const grant of data.grants as Grant[]) {
          if (Boolean(grant.allowed)) matrix[grant.roleCode]?.push(grant.permissionCode);
        }
        setRoles(data.roles);
        setPermissions(data.permissions);
        setGrants(matrix);
        setSelectedRole((data.roles as Role[]).find((role) => role.code !== "admin")?.code || "");
        setMessage("");
      } catch (error) {
        if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : "โหลดสิทธิ์ไม่สำเร็จ");
      }
    }
    void load();
    return () => controller.abort();
  }, []);

  function togglePermission(code: string, checked: boolean) {
    setGrants((current) => {
      const selected = new Set(current[selectedRole] || []);
      if (checked) selected.add(code);
      else selected.delete(code);
      return { ...current, [selectedRole]: [...selected] };
    });
  }

  async function save() {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/staff/permissions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roleCode: selectedRole, permissions: grants[selectedRole] || [] }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "บันทึกสิทธิ์ไม่สำเร็จ");
      setMessage("บันทึกสิทธิ์เรียบร้อยแล้ว");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "บันทึกสิทธิ์ไม่สำเร็จ");
    } finally {
      setBusy(false);
    }
  }

  const role = roles.find((item) => item.code === selectedRole);
  return (
    <main className="st-page">
      <section className="st-shell">
        <header className="st-head">
          <Link className="st-back" href="/staff">← กลับหน้าจัดการพนักงาน</Link>
          <p className="st-eyebrow">INSTALL · ACCESS CONTROL</p>
          <h1>จัดการสิทธิ์ตามบทบาท</h1>
          <p className="st-sub">เปลี่ยนสิทธิ์ที่ตรวจสอบจาก Server/API ได้ ผู้ใช้ทั่วไปแก้สิทธิ์ของ Admin ไม่ได้</p>
        </header>

        {roles.length > 0 && <section className="st-list">
          <div className="a-field"><label htmlFor="permission-role">บทบาท</label>
            <select className="form-control" id="permission-role" value={selectedRole} onChange={(event) => setSelectedRole(event.target.value)}>
              {roles.filter((item) => item.code !== "admin").map((item) => <option key={item.code} value={item.code}>{item.name} ({item.code})</option>)}
            </select>
          </div>
          <h2>{role?.name || "Permission"}</h2>
          <div className="table-responsive">
            <table className="s-table">
              <thead><tr><th>Permission</th><th>อนุญาต</th></tr></thead>
              <tbody>{permissions.map((permission) => <tr key={permission.code}>
                <td><strong>{permission.name}</strong><small className="d-block text-secondary">{permission.code}</small></td>
                <td><input type="checkbox" checked={(grants[selectedRole] || []).includes(permission.code)} onChange={(event) => togglePermission(permission.code, event.target.checked)} aria-label={`อนุญาต ${permission.name} ให้ ${role?.name || selectedRole}`} /></td>
              </tr>)}</tbody>
            </table>
          </div>
          <button className="btn btn-primary mt-3" type="button" onClick={() => void save()} disabled={busy || !selectedRole}>{busy ? "กำลังบันทึก…" : "บันทึกสิทธิ์"}</button>
          {message && <p className="mt-3" role={message.includes("ไม่") ? "alert" : "status"}>{message}</p>}
        </section>}
        {!roles.length && <p className="st-list" role="status">{message}</p>}
      </section>
    </main>
  );
}
