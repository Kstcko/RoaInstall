"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";

type Summary = { total: number; waiting: number; progress: number; done: number; overdue: number; trashed: number };
type Job = { id: string; jobNumber: string; jobName: string | null; deliveryDate: string; status: "waiting" | "progress" | "done" };
type SiteUpdate = { id: string; title: string; body: string; category: string; createdAt: string; author: string };

const statusLabels: Record<Job["status"], string> = {
  waiting: "รอดำเนินการ",
  progress: "กำลังดำเนินการ",
  done: "เสร็จสิ้น",
};

export default function HomeDashboard() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [message, setMessage] = useState("กำลังโหลดข้อมูล Dashboard…");
  const [signedIn, setSignedIn] = useState(false);
  const [canViewJobs, setCanViewJobs] = useState(false);
  const [canPublish, setCanPublish] = useState(false);
  const [updates, setUpdates] = useState<SiteUpdate[]>([]);
  const [updatesMessage, setUpdatesMessage] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [publishMessage, setPublishMessage] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    async function loadDashboard() {
      try {
        const sessionResponse = await fetch("/api/auth/session", { cache: "no-store", signal: controller.signal });
        const session = await sessionResponse.json();
        if (!sessionResponse.ok) throw new Error(session.error || "ตรวจสอบสถานะบัญชีไม่สำเร็จ");
        if (!session.user || !session.permissions?.includes("jobs.view")) {
          setSignedIn(Boolean(session.user));
          setMessage(session.user ? "บัญชีนี้ยังไม่มีสิทธิ์ดูรายการงาน" : "เข้าสู่ระบบเพื่อดู Dashboard และรายการงาน");
          return;
        }

        setSignedIn(true);
        setCanViewJobs(true);
        setCanPublish(session.permissions.includes("users.manage"));
        const [summaryResponse, jobsResponse] = await Promise.all([
          fetch("/api/reports/jobs", { cache: "no-store", signal: controller.signal }),
          fetch("/api/jobs?page=1", { cache: "no-store", signal: controller.signal }),
        ]);
        const [summaryData, jobsData] = await Promise.all([summaryResponse.json(), jobsResponse.json()]);
        if (!summaryResponse.ok) throw new Error(summaryData.error || "โหลดสรุปงานไม่สำเร็จ");
        if (!jobsResponse.ok) throw new Error(jobsData.error || "โหลดรายการงานไม่สำเร็จ");
        setSummary(summaryData as Summary);
        setJobs((jobsData.jobs as Job[]).slice(0, 5));
        setMessage("");
        try {
          const updatesResponse = await fetch("/api/site-updates", { cache: "no-store", signal: controller.signal });
          const updatesData = await updatesResponse.json();
          if (!updatesResponse.ok) throw new Error(updatesData.error || "โหลดประกาศไม่สำเร็จ");
          setUpdates(updatesData.updates as SiteUpdate[]);
        } catch (error) {
          if (!controller.signal.aborted) setUpdatesMessage(error instanceof Error ? error.message : "โหลดประกาศไม่สำเร็จ");
        }
      } catch (error) {
        if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : "โหลด Dashboard ไม่สำเร็จ");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void loadDashboard();
    return () => controller.abort();
  }, []);

  async function publishUpdate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setPublishing(true);
    setPublishMessage("");
    try {
      const response = await fetch("/api/site-updates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: form.get("title"), body: form.get("body"), category: "general" }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "เผยแพร่ประกาศไม่สำเร็จ");
      formElement.reset();
      const updatesResponse = await fetch("/api/site-updates", { cache: "no-store" });
      const updatesData = await updatesResponse.json();
      if (!updatesResponse.ok) throw new Error(updatesData.error || "โหลดประกาศใหม่ไม่สำเร็จ");
      setUpdates(updatesData.updates as SiteUpdate[]);
      setPublishMessage("เผยแพร่ประกาศแล้ว");
    } catch (error) {
      setPublishMessage(error instanceof Error ? error.message : "เผยแพร่ประกาศไม่สำเร็จ");
    } finally {
      setPublishing(false);
    }
  }

  return (
    <section className="container py-5" aria-busy={loading} aria-labelledby="home-dashboard-title">
      <div className="d-flex flex-wrap align-items-end justify-content-between gap-3 mb-4">
        <div>
          <span className="i-eyebrow">RoaInstall</span>
          <h2 id="home-dashboard-title" className="h3 mb-1">ภาพรวมงานติดตั้ง</h2>
          <p className="mb-0 text-secondary">ข้อมูลจากรายการงานและฐานข้อมูลปัจจุบัน</p>
        </div>
        <Link className="btn btn-primary" href={canViewJobs ? "/install" : signedIn ? "/profile" : "/login"}>{canViewJobs ? "ดูงานทั้งหมด" : signedIn ? "ดูโปรไฟล์" : "เข้าสู่ระบบ"}</Link>
      </div>

      {summary ? <>
        <div className="s-stats" aria-label="สรุปจำนวนงาน">
          <div className="s-stat"><div className="s-stat-head">งานทั้งหมด</div><strong>{summary.total}</strong></div>
          <div className="s-stat"><div className="s-stat-head">รอดำเนินการ</div><strong>{summary.waiting}</strong></div>
          <div className="s-stat"><div className="s-stat-head">กำลังดำเนินการ</div><strong>{summary.progress}</strong></div>
          <div className="s-stat"><div className="s-stat-head">เสร็จสิ้น</div><strong>{summary.done}</strong></div>
        </div>

        <div className="s-table-box mt-4">
          <div className="p-3 d-flex justify-content-between align-items-center">
            <h3 className="h5 mb-0">งานล่าสุด</h3>
            <Link href="/install">ดูทั้งหมด</Link>
          </div>
          <div className="table-responsive">
            <table className="s-table mb-0">
              <thead><tr><th>เลขที่งาน</th><th>ชื่องาน</th><th>วันจัดส่ง</th><th>สถานะ</th></tr></thead>
              <tbody>
                {jobs.map((job) => <tr key={job.id}>
                  <td>{job.jobNumber}</td><td>{job.jobName || "—"}</td><td>{String(job.deliveryDate).slice(0, 10)}</td><td>{statusLabels[job.status]}</td>
                </tr>)}
                {!jobs.length && <tr><td colSpan={4} className="text-center py-4">ยังไม่มีรายการงาน</td></tr>}
              </tbody>
            </table>
          </div>
        </div>

        <section className="settings-box mt-4" id="site-updates" aria-labelledby="site-updates-title">
          <h3 id="site-updates-title" className="h5">ประกาศจากผู้ดูแลระบบ</h3>
          {updates.map((update) => <article className="border-bottom py-3" key={update.id}>
            <div className="d-flex flex-wrap justify-content-between gap-2"><strong>{update.title}</strong><small className="text-secondary">{update.author} · {String(update.createdAt).slice(0, 16)}</small></div>
            <p className="mb-0 mt-2" style={{ whiteSpace: "pre-wrap" }}>{update.body}</p>
          </article>)}
          {!updates.length && <p role="status">{updatesMessage || "ยังไม่มีประกาศ"}</p>}
          {canPublish && <form className="mt-3" onSubmit={publishUpdate}>
            <h4 className="h6">เผยแพร่ประกาศใหม่</h4>
            <label className="form-label" htmlFor="announcement-title">หัวข้อ</label><input className="form-control mb-2" id="announcement-title" name="title" required maxLength={180} />
            <label className="form-label" htmlFor="announcement-body">เนื้อหา</label><textarea className="form-control mb-2" id="announcement-body" name="body" required maxLength={5000} rows={3} />
            <button className="btn btn-primary" type="submit" disabled={publishing}>{publishing ? "กำลังเผยแพร่…" : "เผยแพร่"}</button>
            {publishMessage && <p className="mt-2" role={publishMessage.includes("ไม่") ? "alert" : "status"}>{publishMessage}</p>}
          </form>}
        </section>
      </> : <p className="alert alert-light border" role={loading ? "status" : "alert"}>{message}</p>}
    </section>
  );
}
