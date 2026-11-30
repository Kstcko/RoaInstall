"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

type TrashedJob = { id: string; jobNumber: string; jobName: string | null; deliveryDate: string; deletedAt: string; status: "waiting" | "progress" | "done"; permanentDeleteAllowed: boolean | number; daysRemaining: number };

export default function TrashPage() {
  const [jobs, setJobs] = useState<TrashedJob[]>([]);
  const [message, setMessage] = useState("กำลังโหลดถังขยะ…");
  const [busyId, setBusyId] = useState("");
  const [reload, setReload] = useState(0);
  const [canRestore, setCanRestore] = useState(false);
  const [canDeletePermanently, setCanDeletePermanently] = useState(false);
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);

  useEffect(() => {
    const controller = new AbortController();
    async function loadTrash() {
      try {
        const params = new URLSearchParams({ trash: "1", page: String(page) });
        if (appliedQuery) params.set("q", appliedQuery);
        if (status) params.set("status", status);
        const response = await fetch(`/api/jobs?${params}`, { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "โหลดถังขยะไม่สำเร็จ");
        setJobs(data.jobs);
        setTotal(data.total);
        setTotalPages(data.totalPages);
        setMessage(data.jobs.length ? "" : "ไม่มีงานในถังขยะ");
      } catch (error) {
        if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : "โหลดถังขยะไม่สำเร็จ");
      }
    }
    void loadTrash();
    return () => controller.abort();
  }, [reload, appliedQuery, status, page]);

  useEffect(() => {
    const controller = new AbortController();
    async function loadPermissions() {
      try {
        const response = await fetch("/api/auth/session", { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        setCanRestore(data.permissions?.includes("trash.restore") === true);
        setCanDeletePermanently(data.permissions?.includes("trash.permanent_delete") === true);
      } catch {
        if (!controller.signal.aborted) {
          setCanRestore(false);
          setCanDeletePermanently(false);
        }
      }
    }
    void loadPermissions();
    return () => controller.abort();
  }, []);

  const mutate = useCallback(async (jobId: string, method: "PATCH" | "DELETE") => {
    setBusyId(jobId);
    setMessage("");
    try {
      const response = await fetch(`/api/jobs/${jobId}/trash`, { method });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "ทำรายการไม่สำเร็จ");
      setReload((value) => value + 1);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "ทำรายการไม่สำเร็จ");
    } finally {
      setBusyId("");
    }
  }, []);

  return (
    <main className="simple-page">
      <Link href="/install" className="simple-back">← กลับหน้ารายการงาน</Link>
      <h1>ถังขยะงานติดตั้ง</h1>
      <form className="s-toolbar" role="search" onSubmit={(event) => { event.preventDefault(); setPage(1); setAppliedQuery(query.trim()); setReload((value) => value + 1); }}>
        <label className="visually-hidden" htmlFor="trash-search">ค้นหางานในถังขยะ</label>
        <input id="trash-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="ค้นหาเลขที่งานหรือชื่องาน" maxLength={120} />
        <label htmlFor="trash-status">สถานะ</label><select id="trash-status" value={status} onChange={(event) => { setPage(1); setStatus(event.target.value); }}><option value="">ทั้งหมด</option><option value="waiting">รอดำเนินการ</option><option value="progress">กำลังดำเนินการ</option><option value="done">เสร็จสิ้น</option></select>
        <button className="btn btn-primary" type="submit">ค้นหา</button>
      </form>
      {jobs.length ? (
        <section className="s-table-box">
          <table className="s-table">
            <thead><tr><th>เลขที่งาน</th><th>ชื่องาน</th><th>วันจัดส่ง</th><th>สถานะ</th><th>ลบเมื่อ</th><th>กู้คืนได้อีก</th><th>จัดการ</th></tr></thead>
            <tbody>{jobs.map((job) => (
              <tr key={job.id}>
                <td>{job.jobNumber}</td><td>{job.jobName || "—"}</td><td>{String(job.deliveryDate).slice(0, 10)}</td><td>{job.status}</td><td>{String(job.deletedAt).slice(0, 16)}</td><td>{Boolean(job.permanentDeleteAllowed) ? "ครบ 30 วัน" : `${job.daysRemaining} วัน`}</td>
                <td>
                  {canRestore && <button type="button" disabled={busyId === job.id} onClick={() => void mutate(job.id, "PATCH")}>กู้คืน</button>}{" "}
                  {canDeletePermanently && <button type="button" disabled={busyId === job.id || !Boolean(job.permanentDeleteAllowed)} title={!Boolean(job.permanentDeleteAllowed) ? `ลบถาวรได้หลังครบ 30 วัน (${job.daysRemaining} วัน)` : undefined} onClick={() => {
                    if (window.confirm("ลบงานนี้ถาวรหรือไม่? การลบนี้กู้คืนไม่ได้")) void mutate(job.id, "DELETE");
                  }}>ลบถาวร</button>}
                </td>
              </tr>
            ))}</tbody>
          </table>
          <div className="s-table-foot"><span>แสดง {(page - 1) * 50 + 1}–{Math.min(page * 50, total)} จาก {total} รายการ</span><div className="s-pagination"><button type="button" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>ก่อนหน้า</button><span>หน้า {page} / {totalPages}</span><button type="button" disabled={page >= totalPages} onClick={() => setPage((value) => value + 1)}>ถัดไป</button></div></div>
        </section>
      ) : <section className="simple-state"><strong>{message}</strong><span>ไม่พบรายการในหน้านี้ · ทั้งหมด {total} รายการ</span></section>}
      {jobs.length > 0 && message && <p role="alert">{message}</p>}
    </main>
  );
}
