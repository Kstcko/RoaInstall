"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";

type Job = {
  id: string;
  jobNumber: string;
  jobName: string | null;
  supervisorId: string;
  assistantId: string | null;
  supervisor: string;
  assistant: string | null;
  createdDate: string;
  deliveryDate: string;
  status: "waiting" | "progress" | "done";
};

type JobsResponse = {
  jobs: Job[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  statusCounts: Record<Job["status"], number>;
};
type Person = { id: string; displayName: string };
type CurrentUser = { displayName: string; role: string };
type JobItem = { id?: string; key: string; itemName: string; serialNumber: string; department: string; assignedUserId: string; assignedUser?: string | null };
type SortField = "jobNumber" | "jobName" | "supervisor" | "assistant" | "createdDate" | "deliveryDate" | "status";

const statusLabel: Record<Job["status"], string> = {
  waiting: "รอดำเนินการ",
  progress: "กำลังดำเนินการ",
  done: "เสร็จสิ้น",
};

export default function InstallPage() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [statusCounts, setStatusCounts] = useState<JobsResponse["statusCounts"]>({ waiting: 0, progress: 0, done: 0 });
  const [message, setMessage] = useState("กำลังโหลดรายการงาน…");
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<{ field: SortField; order: "asc" | "desc" }>({ field: "deliveryDate", order: "asc" });
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [canDelete, setCanDelete] = useState(false);
  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [canAssign, setCanAssign] = useState(false);
  const [canChangeStatus, setCanChangeStatus] = useState(false);
  const [detailsJob, setDetailsJob] = useState<Job | null>(null);
  const [jobEdit, setJobEdit] = useState<Job | null>(null);
  const [itemsJob, setItemsJob] = useState<Job | null>(null);
  const [jobItems, setJobItems] = useState<JobItem[]>([]);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [itemsError, setItemsError] = useState("");
  const [savingItems, setSavingItems] = useState(false);
  const [supervisors, setSupervisors] = useState<Person[]>([]);
  const [assistants, setAssistants] = useState<Person[]>([]);
  const [savingJob, setSavingJob] = useState(false);
  const [statusJob, setStatusJob] = useState<Job | null>(null);
  const [nextStatus, setNextStatus] = useState<Job["status"]>("progress");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [statusError, setStatusError] = useState("");
  const [savingStatus, setSavingStatus] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function loadJobs() {
      const params = new URLSearchParams({ page: String(page) });
      if (appliedQuery) params.set("q", appliedQuery);
      if (filter) params.set("status", filter);
      params.set("sort", sort.field);
      params.set("order", sort.order);
      try {
        const response = await fetch(`/api/jobs?${params}`, { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "โหลดรายการงานไม่สำเร็จ");
        const result = data as JobsResponse;
        setJobs(result.jobs);
        setStatusCounts(result.statusCounts);
        setTotal(result.total);
        setTotalPages(result.totalPages);
        if (result.page !== page) setPage(result.page);
        setMessage(result.total ? "" : "ไม่พบรายการงาน");
      } catch (error) {
        if (!controller.signal.aborted) {
          setJobs([]);
          setTotal(0);
          setTotalPages(1);
          setMessage(error instanceof Error ? error.message : "โหลดรายการงานไม่สำเร็จ");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void loadJobs();
    return () => controller.abort();
  }, [appliedQuery, filter, page, reload, sort]);

  useEffect(() => {
    const controller = new AbortController();
    async function loadSession() {
      try {
        const response = await fetch("/api/auth/session", { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        setCurrentUser(data.user || null);
        setCanDelete(data.permissions?.includes("jobs.delete") === true);
        setCanEdit(data.permissions?.includes("jobs.update") === true);
        setCanAssign(data.permissions?.includes("jobs.assign_supervisor") === true);
        setCanChangeStatus(data.permissions?.includes("jobs.change_status") === true);
      } catch {
        if (!controller.signal.aborted) {
          setCurrentUser(null);
          setCanDelete(false);
          setCanEdit(false);
          setCanAssign(false);
          setCanChangeStatus(false);
        }
      }
    }
    void loadSession();
    return () => controller.abort();
  }, []);

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setPage(1);
    setAppliedQuery(query.trim());
    setReload((value) => value + 1);
  }

  function changeFilter(value: string) {
    setLoading(true);
    setPage(1);
    setFilter(value);
  }

  function changePage(nextPage: number) {
    setLoading(true);
    setPage(nextPage);
  }

  function changeSort(field: SortField) {
    setLoading(true);
    setPage(1);
    setSort((current) => ({ field, order: current.field === field && current.order === "asc" ? "desc" : "asc" }));
  }

  async function openEditor(job: Job) {
    setJobEdit(job);
    setMessage("");
    if (!canAssign) return;
    try {
      const response = await fetch("/api/jobs/assignees", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "โหลดรายชื่อผู้รับผิดชอบไม่สำเร็จ");
      setSupervisors(data.supervisors);
      setAssistants(data.assistants);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "โหลดรายชื่อผู้รับผิดชอบไม่สำเร็จ");
    }
  }

  async function submitJobEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!jobEdit) return;
    const form = new FormData(event.currentTarget);
    const body: Record<string, string | null> = {};
    if (canEdit) {
      body.jobNumber = String(form.get("jobNumber") || "").trim();
      body.jobName = String(form.get("jobName") || "").trim() || null;
      body.createdDate = String(form.get("createdDate") || "");
      body.deliveryDate = String(form.get("deliveryDate") || "");
    }
    if (canAssign) {
      body.supervisorId = String(form.get("supervisorId") || "");
      body.assistantId = String(form.get("assistantId") || "") || null;
    }
    setSavingJob(true);
    setMessage("");
    try {
      const response = await fetch(`/api/jobs/${jobEdit.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "บันทึกงานไม่สำเร็จ");
      setJobEdit(null);
      setLoading(true);
      setReload((value) => value + 1);
      setMessage("บันทึกงานแล้ว");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "บันทึกงานไม่สำเร็จ");
    } finally {
      setSavingJob(false);
    }
  }

  async function openItems(job: Job) {
    setItemsJob(job);
    setItemsLoading(true);
    setItemsError("");
    try {
      const responses = await Promise.all([
        fetch(`/api/jobs/${job.id}/items`, { cache: "no-store" }),
        canAssign ? fetch("/api/jobs/assignees", { cache: "no-store" }) : Promise.resolve(null),
      ]);
      const itemData = await responses[0].json();
      if (!responses[0].ok) throw new Error(itemData.error || "โหลดรายการอุปกรณ์ไม่สำเร็จ");
      const existingItems = itemData.items as Omit<JobItem, "key">[];
      setJobItems(existingItems.map((item) => ({ ...item, key: item.id || globalThis.crypto.randomUUID(), assignedUserId: item.assignedUserId || "" })));
      if (responses[1]) {
        const peopleData = await responses[1].json();
        if (!responses[1].ok) throw new Error(peopleData.error || "โหลดรายชื่อผู้รับผิดชอบไม่สำเร็จ");
        setSupervisors(peopleData.supervisors);
        setAssistants(peopleData.assistants);
      }
    } catch (error) {
      setItemsError(error instanceof Error ? error.message : "โหลดรายการอุปกรณ์ไม่สำเร็จ");
    } finally {
      setItemsLoading(false);
    }
  }

  async function submitItems(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!itemsJob || !canEdit) return;
    setSavingItems(true);
    setItemsError("");
    try {
      const response = await fetch(`/api/jobs/${itemsJob.id}/items`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: jobItems.map(({ id, itemName, serialNumber, department, assignedUserId }) => ({ id, itemName, serialNumber, department, assignedUserId })) }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "บันทึกรายการอุปกรณ์ไม่สำเร็จ");
      setItemsJob(null);
      setLoading(true);
      setReload((value) => value + 1);
    } catch (error) {
      setItemsError(error instanceof Error ? error.message : "บันทึกรายการอุปกรณ์ไม่สำเร็จ");
    } finally {
      setSavingItems(false);
    }
  }

  async function moveToTrash(jobId: string) {
    try {
      const response = await fetch(`/api/jobs/${jobId}/trash`, { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "ย้ายงานไปถังขยะไม่สำเร็จ");
      setLoading(true);
      setReload((value) => value + 1);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "ย้ายงานไปถังขยะไม่สำเร็จ");
    }
  }

  function openStatusDialog(job: Job) {
    setStatusJob(job);
    setNextStatus(job.status === "waiting" ? "progress" : "done");
    setUsername("");
    setPassword("");
    setStatusError("");
  }

  async function submitStatus(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!statusJob) return;
    setSavingStatus(true);
    setStatusError("");
    try {
      const response = await fetch(`/api/jobs/${statusJob.id}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: nextStatus,
          ...(nextStatus === "done" ? { username: username.trim(), password } : {}),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "เปลี่ยนสถานะงานไม่สำเร็จ");
      setStatusJob(null);
      setPassword("");
      setLoading(true);
      setReload((value) => value + 1);
    } catch (error) {
      setStatusError(error instanceof Error ? error.message : "เปลี่ยนสถานะงานไม่สำเร็จ");
    } finally {
      setSavingStatus(false);
    }
  }

  return (
    <div className="s-layout">
      <aside className="s-side">
        <Link href="/" className="s-brand">
          <span className="s-brand-icon"><i className="bi bi-wrench-adjustable" /></span>
          <span>Install<small>ระบบจัดการงาน</small></span>
        </Link>
        <nav className="s-menu" aria-label="เมนูหลัก">
          <Link href="/"><i className="bi bi-grid-1x2" />หน้าแรก</Link>
          <Link className="active" href="/install" aria-current="page"><i className="bi bi-list-check" />งานทั้งหมด</Link>
          <Link href="/trash"><i className="bi bi-trash3" />ถังขยะ</Link>
          <Link href="/report"><i className="bi bi-bar-chart-line" />รายงาน</Link>
          <Link href="/profile"><i className="bi bi-person" />โปรไฟล์</Link>
        </nav>
        <Link className="s-user" href={currentUser ? "/profile" : "/login"}><strong>{currentUser?.displayName || "ผู้ใช้งาน"}</strong><small>{currentUser?.role || "เข้าสู่ระบบ"}</small></Link>
      </aside>

      <main className="s-main">
        <div className="s-top">
          <form className="s-search" onSubmit={submitSearch} role="search">
            <i className="bi bi-search" aria-hidden="true" />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="ค้นหาเลขที่งานหรือชื่องาน" aria-label="ค้นหารายการงาน" maxLength={120} />
            <button className="s-search-submit" type="submit" disabled={loading}>ค้นหา</button>
          </form>
          <span className="s-system-alert">สถานะระบบ · Install</span>
        </div>

        <section className="s-stats" aria-label="สรุปสถานะงาน">
          <div className="s-stat"><div className="s-stat-head">งานที่ตรงกับตัวกรอง</div><strong>{total}</strong></div>
          {(Object.keys(statusLabel) as Job["status"][]).map((status) => (
            <div className="s-stat" key={status}><div className="s-stat-head">{statusLabel[status]}</div><strong>{statusCounts[status]}</strong></div>
          ))}
        </section>

        <div className="s-toolbar">
          <div className="s-filter-list">
            <label className="s-filter-label" htmlFor="status-filter">สถานะ</label>
            <select id="status-filter" className="s-select" value={filter} onChange={(event) => changeFilter(event.target.value)}>
              <option value="">ทั้งหมด</option>
              <option value="waiting">รอดำเนินการ</option>
              <option value="progress">กำลังดำเนินการ</option>
              <option value="done">เสร็จสิ้น</option>
            </select>
          </div>
          <div className="s-tools"><Link className="s-add" href="/install/new"><i className="bi bi-plus-circle" />เพิ่มงานใหม่</Link></div>
        </div>

      {jobs.length > 0 && message && <p role="alert" className="text-danger">{message}</p>}

        <section className="s-table-box" aria-busy={loading}>
          <table className="s-table">
            <thead><tr>
              {([["jobNumber", "เลขที่งาน"], ["jobName", "ชื่องาน"], ["supervisor", "หัวหน้าช่าง"], ["assistant", "ผู้ช่วยติดตั้ง"], ["createdDate", "วันที่สร้าง"], ["deliveryDate", "วันจัดส่ง"], ["status", "สถานะ"]] as [SortField, string][]).map(([field, label]) => (
                <th key={field} aria-sort={sort.field === field ? sort.order === "asc" ? "ascending" : "descending" : "none"}>
                  <button type="button" onClick={() => changeSort(field)}>{label}{sort.field === field ? (sort.order === "asc" ? " ↑" : " ↓") : ""}</button>
                </th>
              ))}
              <th>ดู / จัดการ</th>
            </tr></thead>
            <tbody>
              {jobs.map((job) => (
                <tr key={job.id}>
                  <td>{job.jobNumber}</td><td>{job.jobName || "—"}</td><td>{job.supervisor}</td><td>{job.assistant || "—"}</td>
                  <td>{String(job.createdDate).slice(0, 10)}</td><td>{String(job.deliveryDate).slice(0, 10)}</td>
                  <td><span className={`status-${job.status}`}>{statusLabel[job.status]}</span></td>
                  <td>
                    <button className="btn btn-sm btn-outline-secondary" type="button" onClick={() => setDetailsJob(job)}>รายละเอียด</button>{" "}
                    <button className="btn btn-sm btn-outline-secondary" type="button" onClick={() => void openItems(job)}>อุปกรณ์</button>{" "}
                    {(canEdit || canAssign) && <button className="btn btn-sm btn-outline-primary" type="button" onClick={() => void openEditor(job)}>แก้ไข</button>}{" "}
                    {canChangeStatus && job.status !== "done" && <button type="button" onClick={() => openStatusDialog(job)} aria-label={`เปลี่ยนสถานะงาน ${job.jobNumber}`}>เปลี่ยนสถานะ</button>}
                    {canDelete && <button type="button" onClick={() => { if (window.confirm(`ย้ายงาน ${job.jobNumber} ไปถังขยะหรือไม่?`)) void moveToTrash(job.id); }}>ย้ายไปถังขยะ</button>}
                  </td>
                </tr>
              ))}
              {!jobs.length && <tr><td colSpan={8} className="text-center py-5">{message}</td></tr>}
            </tbody>
          </table>
          <div className="s-table-foot">
            <span>แสดง {jobs.length ? (page - 1) * 50 + 1 : 0}–{Math.min(page * 50, total)} จาก {total} รายการ</span>
            <div className="s-pagination" aria-label="แบ่งหน้า">
              <button type="button" onClick={() => changePage(page - 1)} disabled={loading || page <= 1}>ก่อนหน้า</button>
              <span>หน้า {page} / {totalPages}</span>
              <button type="button" onClick={() => changePage(page + 1)} disabled={loading || page >= totalPages}>ถัดไป</button>
            </div>
          </div>
        </section>
      </main>
      {itemsJob && (
        <div className="s-status-dialog" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !savingItems) setItemsJob(null); }}>
          <form className="s-status-form" role="dialog" aria-modal="true" aria-labelledby="job-items-title" onSubmit={submitItems}>
            <h2 id="job-items-title">รายการอุปกรณ์ · {itemsJob.jobNumber}</h2>
            {itemsLoading ? <p role="status">กำลังโหลดรายการอุปกรณ์…</p> : <>
              {jobItems.map((item, index) => <fieldset className="form-group" key={item.key}>
                <legend>อุปกรณ์ {index + 1}</legend>
                <label htmlFor={`existing-item-name-${item.key}`}>ชื่ออุปกรณ์</label><input className="form-control" id={`existing-item-name-${item.key}`} value={item.itemName} required maxLength={255} disabled={!canEdit} onChange={(event) => setJobItems((current) => current.map((row) => row.key === item.key ? { ...row, itemName: event.target.value } : row))} />
                <label htmlFor={`existing-item-serial-${item.key}`}>Serial Number</label><input className="form-control" id={`existing-item-serial-${item.key}`} value={item.serialNumber} maxLength={160} disabled={!canEdit} onChange={(event) => setJobItems((current) => current.map((row) => row.key === item.key ? { ...row, serialNumber: event.target.value } : row))} />
                <label htmlFor={`existing-item-department-${item.key}`}>แผนก</label><input className="form-control" id={`existing-item-department-${item.key}`} value={item.department || ""} maxLength={160} disabled={!canEdit} onChange={(event) => setJobItems((current) => current.map((row) => row.key === item.key ? { ...row, department: event.target.value } : row))} />
                <label htmlFor={`existing-item-assignee-${item.key}`}>ผู้รับผิดชอบ</label><select className="form-control" id={`existing-item-assignee-${item.key}`} value={item.assignedUserId} disabled={!canAssign} onChange={(event) => setJobItems((current) => current.map((row) => row.key === item.key ? { ...row, assignedUserId: event.target.value } : row))}><option value="">ไม่ระบุ</option>{[...supervisors, ...assistants].map((person) => <option key={person.id} value={person.id}>{person.displayName}</option>)}</select>
                {canEdit && <button className="btn btn-sm btn-outline-danger mt-2" type="button" disabled={Boolean(item.assignedUserId && !canAssign)} onClick={() => setJobItems((current) => current.filter((row) => row.key !== item.key))}>นำรายการออก</button>}
              </fieldset>)}
              {!jobItems.length && <p>ยังไม่มีรายการอุปกรณ์</p>}
              {canEdit && <button className="btn btn-outline-primary" type="button" onClick={() => setJobItems((current) => [...current, { key: globalThis.crypto.randomUUID(), itemName: "", serialNumber: "", department: "", assignedUserId: "" }])} disabled={jobItems.length >= 100}>เพิ่มอุปกรณ์</button>}
            </>}
            {itemsError && <p className="s-status-error" role="alert">{itemsError}</p>}
            <div className="s-status-actions"><button type="button" onClick={() => setItemsJob(null)} disabled={savingItems}>ปิด</button>{canEdit && <button type="submit" disabled={savingItems || itemsLoading}>{savingItems ? "กำลังบันทึก…" : "บันทึกอุปกรณ์"}</button>}</div>
          </form>
        </div>
      )}
      {detailsJob && (
        <div className="s-status-dialog" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setDetailsJob(null); }}>
          <section className="s-status-form" role="dialog" aria-modal="true" aria-labelledby="job-details-title">
            <h2 id="job-details-title">รายละเอียดงาน {detailsJob.jobNumber}</h2>
            <p>ชื่องาน: {detailsJob.jobName || "ไม่ระบุ"}</p>
            <p>หัวหน้าช่าง: {detailsJob.supervisor} · ผู้ช่วยติดตั้ง: {detailsJob.assistant || "ไม่ระบุ"}</p>
            <p>วันที่สร้าง: {String(detailsJob.createdDate).slice(0, 10)} · วันจัดส่ง: {String(detailsJob.deliveryDate).slice(0, 10)}</p>
            <p>สถานะ: {statusLabel[detailsJob.status]}</p>
            <div className="s-status-actions"><button type="button" onClick={() => setDetailsJob(null)}>ปิด</button></div>
          </section>
        </div>
      )}
      {jobEdit && (
        <div className="s-status-dialog" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !savingJob) setJobEdit(null); }}>
          <form className="s-status-form" role="dialog" aria-modal="true" aria-labelledby="job-edit-title" onSubmit={submitJobEdit}>
            <h2 id="job-edit-title">แก้ไขงาน {jobEdit.jobNumber}</h2>
            {canEdit && <>
              <div className="form-group"><label htmlFor="edit-job-number">เลขที่งาน</label><input id="edit-job-number" name="jobNumber" defaultValue={jobEdit.jobNumber} required maxLength={100} /></div>
              <div className="form-group"><label htmlFor="edit-job-name">ชื่องาน</label><input id="edit-job-name" name="jobName" defaultValue={jobEdit.jobName || ""} maxLength={255} /></div>
              <div className="form-group"><label htmlFor="edit-created-date">วันที่สร้าง</label><input id="edit-created-date" name="createdDate" type="date" defaultValue={String(jobEdit.createdDate).slice(0, 10)} required /></div>
              <div className="form-group"><label htmlFor="edit-delivery-date">วันจัดส่ง</label><input id="edit-delivery-date" name="deliveryDate" type="date" defaultValue={String(jobEdit.deliveryDate).slice(0, 10)} required /></div>
            </>}
            {canAssign && <>
              <div className="form-group"><label htmlFor="edit-supervisor">หัวหน้าช่าง</label><select id="edit-supervisor" name="supervisorId" defaultValue={jobEdit.supervisorId} required>{supervisors.map((person) => <option key={person.id} value={person.id}>{person.displayName}</option>)}</select></div>
              <div className="form-group"><label htmlFor="edit-assistant">ผู้ช่วยติดตั้ง</label><select id="edit-assistant" name="assistantId" defaultValue={jobEdit.assistantId || ""}><option value="">ไม่ระบุ</option>{assistants.map((person) => <option key={person.id} value={person.id}>{person.displayName}</option>)}</select></div>
            </>}
            {message && <p role="alert" className="s-status-error">{message}</p>}
            <div className="s-status-actions"><button type="button" onClick={() => setJobEdit(null)} disabled={savingJob}>ยกเลิก</button><button type="submit" disabled={savingJob}>{savingJob ? "กำลังบันทึก…" : "บันทึก"}</button></div>
          </form>
        </div>
      )}
      {statusJob && (
        <div className="s-status-dialog" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !savingStatus) setStatusJob(null); }}>
          <form className="s-status-form" role="dialog" aria-modal="true" aria-labelledby="statusDialogTitle" onSubmit={submitStatus}>
            <h2 id="statusDialogTitle">ยืนยันการเปลี่ยนสถานะ</h2>
            <p>งาน {statusJob.jobNumber}: {statusLabel[statusJob.status]} → {statusLabel[nextStatus]}</p>
            {nextStatus === "done" && <>
              <p>กรุณายืนยัน Username และ Password ก่อนปิดงาน</p>
              <div className="form-group"><label htmlFor="status-username">Username</label><input id="status-username" autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} required maxLength={80} /></div>
              <div className="form-group"><label htmlFor="status-password">Password</label><input id="status-password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required maxLength={256} /></div>
            </>}
            {statusError && <p className="s-status-error" role="alert">{statusError}</p>}
            <div className="s-status-actions">
              <button type="button" onClick={() => setStatusJob(null)} disabled={savingStatus}>ยกเลิก</button>
              <button type="submit" disabled={savingStatus}>{savingStatus ? "กำลังบันทึก…" : "ยืนยัน"}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
