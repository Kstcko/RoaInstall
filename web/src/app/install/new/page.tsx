"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

type Person = { id: string; displayName: string };
type ItemDraft = { key: string; itemName: string; serialNumber: string; department: string; assignedUserId: string };

export default function NewInstallPage() {
  const router = useRouter();
  const [supervisors, setSupervisors] = useState<Person[]>([]);
  const [assistants, setAssistants] = useState<Person[]>([]);
  const [loadingPeople, setLoadingPeople] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [items, setItems] = useState<ItemDraft[]>([{ key: "item-1", itemName: "", serialNumber: "", department: "", assignedUserId: "" }]);

  useEffect(() => {
    const controller = new AbortController();
    async function loadPeople() {
      try {
        const response = await fetch("/api/jobs/assignees", { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "โหลดรายชื่อผู้รับผิดชอบไม่สำเร็จ");
        setSupervisors(data.supervisors);
        setAssistants(data.assistants);
      } catch (error) {
        if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : "โหลดรายชื่อผู้รับผิดชอบไม่สำเร็จ");
      } finally {
        if (!controller.signal.aborted) setLoadingPeople(false);
      }
    }
    void loadPeople();
    return () => controller.abort();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jobNumber: form.get("jobNumber"),
          jobName: form.get("jobName"),
          supervisorId: form.get("supervisorId"),
          assistantId: form.get("assistantId"),
          createdDate: form.get("createdDate"),
          deliveryDate: form.get("deliveryDate"),
          items: items.filter((item) => item.itemName.trim()).map(({ itemName, serialNumber, department, assignedUserId }) => ({ itemName, serialNumber, department, assignedUserId })),
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "บันทึกงานไม่สำเร็จ");
      router.push("/install");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "บันทึกงานไม่สำเร็จ");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="work-page">
      <section className="work-wrap">
        <header className="work-head">
          <Link className="work-back" href="/install">← กลับหน้ารายการงาน</Link>
          <h1>เพิ่มงานใหม่</h1>
          <p>กรอกข้อมูลสำหรับงานติดตั้ง</p>
        </header>
        <form className="work-form" onSubmit={submit}>
          <div className="work-field">
            <label htmlFor="jobNumber">เลขที่งาน</label>
            <input id="jobNumber" name="jobNumber" required maxLength={100} />
          </div>
          <div className="work-field">
            <label htmlFor="jobName">ชื่องาน</label>
            <input id="jobName" name="jobName" maxLength={255} />
          </div>
          <div className="work-field">
            <label htmlFor="supervisorId">หัวหน้าช่างผู้รับผิดชอบ</label>
            <select id="supervisorId" name="supervisorId" required disabled={loadingPeople || supervisors.length === 0}>
              <option value="">{loadingPeople ? "กำลังโหลดรายชื่อ…" : "เลือกหัวหน้าช่าง"}</option>
              {supervisors.map((person) => <option key={person.id} value={person.id}>{person.displayName}</option>)}
            </select>
          </div>
          <div className="work-field">
            <label htmlFor="assistantId">ผู้ช่วยติดตั้ง</label>
            <select id="assistantId" name="assistantId" disabled={loadingPeople}>
              <option value="">ไม่ระบุ</option>
              {assistants.map((person) => <option key={person.id} value={person.id}>{person.displayName}</option>)}
            </select>
          </div>
          <div className="work-row">
            <div className="work-field">
              <label htmlFor="createdDate">วันที่เปิดงาน</label>
              <input id="createdDate" name="createdDate" type="date" required />
            </div>
            <div className="work-field">
              <label htmlFor="deliveryDate">วันจัดส่ง</label>
              <input id="deliveryDate" name="deliveryDate" type="date" required />
            </div>
          </div>
          <fieldset className="work-field">
            <legend>รายการอุปกรณ์</legend>
            {items.map((item, index) => <div className="settings-box" key={item.key}>
              <div className="d-flex justify-content-between align-items-center mb-2"><strong>อุปกรณ์ {index + 1}</strong><button className="btn btn-sm btn-outline-danger" type="button" onClick={() => setItems((current) => current.filter((row) => row.key !== item.key))} disabled={items.length === 1}>นำรายการออก</button></div>
              <div className="settings-grid">
                <label htmlFor={`item-name-${item.key}`}>ชื่ออุปกรณ์<input className="form-control" id={`item-name-${item.key}`} value={item.itemName} maxLength={255} onChange={(event) => setItems((current) => current.map((row) => row.key === item.key ? { ...row, itemName: event.target.value } : row))} /></label>
                <label htmlFor={`item-serial-${item.key}`}>Serial Number<input className="form-control" id={`item-serial-${item.key}`} value={item.serialNumber} maxLength={160} onChange={(event) => setItems((current) => current.map((row) => row.key === item.key ? { ...row, serialNumber: event.target.value } : row))} /></label>
                <label htmlFor={`item-department-${item.key}`}>แผนก<input className="form-control" id={`item-department-${item.key}`} value={item.department} maxLength={160} onChange={(event) => setItems((current) => current.map((row) => row.key === item.key ? { ...row, department: event.target.value } : row))} /></label>
                <label htmlFor={`item-assignee-${item.key}`}>ผู้รับผิดชอบอุปกรณ์<select className="form-control" id={`item-assignee-${item.key}`} value={item.assignedUserId} disabled={loadingPeople} onChange={(event) => setItems((current) => current.map((row) => row.key === item.key ? { ...row, assignedUserId: event.target.value } : row))}><option value="">ไม่ระบุ</option>{assistants.map((person) => <option key={person.id} value={person.id}>{person.displayName}</option>)}</select></label>
              </div>
            </div>)}
            <button className="btn btn-outline-primary" type="button" onClick={() => setItems((current) => current.length >= 100 ? current : [...current, { key: globalThis.crypto.randomUUID(), itemName: "", serialNumber: "", department: "", assignedUserId: "" }])} disabled={items.length >= 100}>เพิ่มรายการอุปกรณ์</button>
          </fieldset>
          {message && <p className="work-message" role="alert">{message}</p>}
          <div className="work-actions">
            <Link className="btn light-button" href="/install">ยกเลิก</Link>
            <button className="btn btn-primary" type="submit" disabled={busy || loadingPeople || supervisors.length === 0}>
              {busy ? "กำลังบันทึก…" : "บันทึกงาน"}
            </button>
          </div>
        </form>
      </section>
    </main>
  );
}
