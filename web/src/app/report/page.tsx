"use client";

import Link from "next/link";
import NextImage from "next/image";
import { useEffect, useState, type FormEvent } from "react";
import InstallReportForm, { type EligibleJob } from "./InstallReportForm";

type Report = { total: number; waiting: number; progress: number; done: number; overdue: number; trashed: number };
type ReportJob = { id: string; jobNumber: string; jobName: string | null; supervisor: string; assistant: string | null; itemNames: string; serialNumbers: string; departments: string; createdDate: string; deliveryDate: string; status: "waiting" | "progress" | "done" };
type Technician = { id: string; displayName: string };
type InstallReport = { id: string; jobId: string; jobNumber: string; checkerName: string; computerType: string; brand: string; createdAt: string };
type InstallReportDetail = InstallReport & { specificationsChecked: boolean | number; neatnessChecked: boolean | number; warrantySealApplied: boolean | number; photos: string[] };

const statusLabels: Record<ReportJob["status"], string> = { waiting: "รอดำเนินการ", progress: "กำลังดำเนินการ", done: "เสร็จสิ้น" };

export default function ReportPage() {
  const [report, setReport] = useState<Report | null>(null);
  const [jobs, setJobs] = useState<ReportJob[]>([]);
  const [technicians, setTechnicians] = useState<Technician[]>([]);
  const [departments, setDepartments] = useState<string[]>([]);
  const [filters, setFilters] = useState({ from: "", to: "", status: "", technician: "", department: "" });
  const [appliedFilters, setAppliedFilters] = useState({ from: "", to: "", status: "", technician: "", department: "" });
  const [truncated, setTruncated] = useState(false);
  const [message, setMessage] = useState("กำลังโหลดรายงาน…");
  const [eligibleJobs, setEligibleJobs] = useState<EligibleJob[]>([]);
  const [installReports, setInstallReports] = useState<InstallReport[]>([]);
  const [installMessage, setInstallMessage] = useState("กำลังโหลด Install Report…");
  const [installReload, setInstallReload] = useState(0);
  const [reportDetail, setReportDetail] = useState<InstallReportDetail | null>(null);
  const [detailMessage, setDetailMessage] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    async function loadReport() {
      try {
        const params = new URLSearchParams(Object.entries(appliedFilters).filter(([, value]) => value));
        const response = await fetch(`/api/reports/jobs?${params}`, { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "โหลดรายงานไม่สำเร็จ");
        setReport(data.summary);
        setJobs(data.jobs);
        setTechnicians(data.technicians);
        setDepartments(data.departments);
        setTruncated(data.truncated);
        setMessage("");
      } catch (error) {
        if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : "โหลดรายงานไม่สำเร็จ");
      }
    }
    void loadReport();
    return () => controller.abort();
  }, [appliedFilters]);

  useEffect(() => {
    const controller = new AbortController();
    async function loadInstallReports() {
      try {
        const response = await fetch("/api/reports/install", { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "โหลด Install Report ไม่สำเร็จ");
        setEligibleJobs(data.eligibleJobs as EligibleJob[]);
        setInstallReports(data.reports as InstallReport[]);
        setInstallMessage("");
      } catch (error) {
        if (!controller.signal.aborted) setInstallMessage(error instanceof Error ? error.message : "โหลด Install Report ไม่สำเร็จ");
      }
    }
    void loadInstallReports();
    return () => controller.abort();
  }, [installReload]);

  async function openReport(jobId: string) {
    setReportDetail(null);
    setDetailMessage("กำลังโหลดรูปภาพและรายละเอียด…");
    try {
      const response = await fetch(`/api/reports/install/${jobId}`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "โหลดรายละเอียด Report ไม่สำเร็จ");
      setReportDetail(data.report as InstallReportDetail);
      setDetailMessage("");
    } catch (error) {
      setDetailMessage(error instanceof Error ? error.message : "โหลดรายละเอียด Report ไม่สำเร็จ");
    }
  }

  function submitFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("กำลังโหลดรายงาน…");
    setAppliedFilters({ ...filters });
  }

  function exportCsv() {
    const escape = (value: string) => {
      const safe = /^[=+@\-\t\r]/.test(value) ? `'${value}` : value;
      return `"${safe.replaceAll('"', '""')}"`;
    };
    const header = ["Job Number", "Job Name", "Supervisor", "Assistant", "Items", "Serial Numbers", "Departments", "Created Date", "Delivery Date", "Status"];
    const rows = jobs.map((job) => [job.jobNumber, job.jobName || "", job.supervisor, job.assistant || "", job.itemNames, job.serialNumbers, job.departments, String(job.createdDate).slice(0, 10), String(job.deliveryDate).slice(0, 10), statusLabels[job.status]]);
    const csv = [header, ...rows].map((row) => row.map(escape).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "roainstall-report.csv";
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <main className="work-page report-page">
      <section className="work-wrap report-wrap">
        <header className="work-head">
          <Link className="work-back" href="/install">← กลับหน้ารายการงาน</Link>
          <h1>รายงานงานติดตั้ง</h1>
          <p>สรุปสถานะงานจากฐานข้อมูล</p>
        </header>
        {report ? (
          <>
          <form className="settings-box" onSubmit={submitFilters}>
            <div className="settings-grid">
              <label>วันที่เริ่มต้น<input type="date" value={filters.from} onChange={(event) => setFilters({ ...filters, from: event.target.value })} /></label>
              <label>วันที่สิ้นสุด<input type="date" value={filters.to} onChange={(event) => setFilters({ ...filters, to: event.target.value })} /></label>
              <label>สถานะ<select value={filters.status} onChange={(event) => setFilters({ ...filters, status: event.target.value })}><option value="">ทั้งหมด</option><option value="waiting">รอดำเนินการ</option><option value="progress">กำลังดำเนินการ</option><option value="done">เสร็จสิ้น</option></select></label>
              <label>ช่างผู้รับผิดชอบ<select value={filters.technician} onChange={(event) => setFilters({ ...filters, technician: event.target.value })}><option value="">ทุกคน</option>{technicians.map((person) => <option key={person.id} value={person.id}>{person.displayName}</option>)}</select></label>
              <label>แผนก<select value={filters.department} onChange={(event) => setFilters({ ...filters, department: event.target.value })}><option value="">ทุกแผนก</option>{departments.map((department) => <option key={department} value={department}>{department}</option>)}</select></label>
            </div>
            <div className="d-flex gap-2 mt-3"><button className="btn btn-primary" type="submit">ใช้ตัวกรอง</button><button className="btn btn-outline-secondary" type="button" onClick={() => { const empty = { from: "", to: "", status: "", technician: "", department: "" }; setFilters(empty); setAppliedFilters(empty); }}>ล้างตัวกรอง</button><button className="btn btn-outline-primary" type="button" onClick={exportCsv} disabled={!jobs.length}>ส่งออก CSV</button></div>
          </form>
          <section className="s-stats" aria-label="สรุปผลรายงาน">
            <div className="s-stat"><div className="s-stat-head">งานทั้งหมด</div><strong>{report.total}</strong></div>
            <div className="s-stat"><div className="s-stat-head">รอดำเนินการ</div><strong>{report.waiting}</strong></div>
            <div className="s-stat"><div className="s-stat-head">กำลังดำเนินการ</div><strong>{report.progress}</strong></div>
            <div className="s-stat"><div className="s-stat-head">เสร็จสิ้น</div><strong>{report.done}</strong></div>
            <div className="s-stat"><div className="s-stat-head">เกินกำหนด</div><strong>{report.overdue}</strong></div>
            <div className="s-stat"><div className="s-stat-head">ในถังขยะ</div><strong>{report.trashed}</strong></div>
          </section>
          <section className="s-table-box mt-4">
            <div className="p-3"><h2 className="h5 mb-0">รายละเอียดงานที่ตรงกับตัวกรอง</h2>{truncated && <p className="text-warning mb-0" role="status">แสดง 1,000 รายการแรก โปรดจำกัดช่วงวันที่เพื่อส่งออกข้อมูลให้ครบ</p>}</div>
            <div className="table-responsive"><table className="s-table mb-0"><thead><tr><th>เลขที่งาน</th><th>ชื่องาน</th><th>หัวหน้าช่าง</th><th>ผู้ช่วยติดตั้ง</th><th>อุปกรณ์</th><th>Serial Number</th><th>แผนก</th><th>วันที่สร้าง</th><th>วันจัดส่ง</th><th>สถานะ</th></tr></thead><tbody>
              {jobs.map((job) => <tr key={job.id}><td>{job.jobNumber}</td><td>{job.jobName || "—"}</td><td>{job.supervisor}</td><td>{job.assistant || "—"}</td><td>{job.itemNames || "—"}</td><td>{job.serialNumbers || "—"}</td><td>{job.departments || "—"}</td><td>{String(job.createdDate).slice(0, 10)}</td><td>{String(job.deliveryDate).slice(0, 10)}</td><td>{statusLabels[job.status]}</td></tr>)}
              {!jobs.length && <tr><td colSpan={10} className="text-center py-4">ไม่พบรายการงาน</td></tr>}
            </tbody></table></div>
          </section>
          <InstallReportForm jobs={eligibleJobs} onSaved={async () => setInstallReload((value) => value + 1)} />
          <section className="s-table-box mt-4">
            <div className="p-3"><h2 className="h5 mb-0">Install Reports</h2>{installMessage && <p role="status" className="mb-0">{installMessage}</p>}</div>
            <div className="table-responsive"><table className="s-table mb-0"><thead><tr><th>เลขที่งาน</th><th>ผู้ตรวจ</th><th>รูปแบบคอมพิวเตอร์</th><th>ยี่ห้อ</th><th>วันที่รายงาน</th><th>รายละเอียด</th></tr></thead><tbody>
              {installReports.map((item) => <tr key={item.id}><td>{item.jobNumber}</td><td>{item.checkerName}</td><td>{item.computerType}</td><td>{item.brand}</td><td>{String(item.createdAt).slice(0, 16)}</td><td><button className="btn btn-sm btn-outline-primary" type="button" onClick={() => void openReport(item.jobId)}>ดูรูปและ Checklist</button></td></tr>)}
              {!installReports.length && !installMessage && <tr><td colSpan={6} className="text-center py-4">ยังไม่มี Install Report</td></tr>}
            </tbody></table></div>
          </section>
          </>
        ) : <p className="work-message" role={message.startsWith("กำลัง") ? "status" : "alert"}>{message}</p>}
      </section>
      {detailMessage && !reportDetail && <div className="s-status-dialog" role="presentation"><section className="s-status-form" role="dialog" aria-modal="true" aria-labelledby="install-report-message"><h2 id="install-report-message">Install Report</h2><p role="status">{detailMessage}</p><div className="s-status-actions"><button type="button" onClick={() => setDetailMessage("")}>ปิด</button></div></section></div>}
      {reportDetail && <div className="s-status-dialog" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setReportDetail(null); }}><section className="s-status-form" role="dialog" aria-modal="true" aria-labelledby="install-report-detail-title">
        <h2 id="install-report-detail-title">Report งาน {reportDetail.jobNumber}</h2><p>ผู้ตรวจ: {reportDetail.checkerName} · {reportDetail.computerType} · {reportDetail.brand}</p>
        <ul><li>ตรวจสอบสเปค: {Boolean(reportDetail.specificationsChecked) ? "ผ่าน" : "ไม่ผ่าน"}</li><li>ตรวจสอบความเรียบร้อย: {Boolean(reportDetail.neatnessChecked) ? "ผ่าน" : "ไม่ผ่าน"}</li><li>ติดวอย: {Boolean(reportDetail.warrantySealApplied) ? "ผ่าน" : "ไม่ผ่าน"}</li></ul>
        <div className="report-photo-preview">{reportDetail.photos.map((photo, index) => <figure key={`${reportDetail.id}-${index}`}><NextImage src={photo} alt={`รูปประกอบ Report ${index + 1}`} width={240} height={180} unoptimized style={{ objectFit: "contain" }} /><figcaption>รูปที่ {index + 1}</figcaption></figure>)}</div>
        <div className="s-status-actions"><button type="button" onClick={() => setReportDetail(null)}>ปิด</button></div>
      </section></div>}
    </main>
  );
}
