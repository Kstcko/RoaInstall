"use client";

import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import NextImage from "next/image";

export type EligibleJob = {
  id: string;
  jobNumber: string;
  jobName: string | null;
  supervisor: string;
  assistant: string | null;
  serialNumbers: string | null;
  departments: string | null;
};

function canvasBlob(canvas: HTMLCanvasElement, quality: number) {
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
}

function blobToDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("อ่านรูปภาพไม่สำเร็จ"));
    reader.readAsDataURL(blob);
  });
}

async function compressPhoto(file: File): Promise<string> {
  if (!/^(image\/(jpeg|png|webp))$/.test(file.type) || file.size > 20_000_000) throw new Error("เลือกไฟล์ JPG, PNG หรือ WEBP ขนาดไม่เกิน 20 MB ต่อรูป");
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode();
    if (image.naturalWidth > 12_000 || image.naturalHeight > 12_000) throw new Error("ความละเอียดรูปภาพสูงเกินไป");
    const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("เตรียมรูปภาพไม่สำเร็จ");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    let blob = await canvasBlob(canvas, 0.74);
    if (!blob) throw new Error("ประมวลผลรูปภาพไม่สำเร็จ");
    if (blob.size > 600_000) {
      const resize = Math.min(1, 1050 / Math.max(canvas.width, canvas.height));
      const reduced = document.createElement("canvas");
      reduced.width = Math.max(1, Math.round(canvas.width * resize));
      reduced.height = Math.max(1, Math.round(canvas.height * resize));
      const reducedContext = reduced.getContext("2d");
      if (!reducedContext) throw new Error("ปรับขนาดรูปภาพไม่สำเร็จ");
      reducedContext.fillStyle = "#fff";
      reducedContext.fillRect(0, 0, reduced.width, reduced.height);
      reducedContext.drawImage(canvas, 0, 0, reduced.width, reduced.height);
      blob = await canvasBlob(reduced, 0.58);
    }
    if (!blob || blob.size > 600_000) throw new Error("รูปภาพมีขนาดใหญ่เกินไปหลังปรับขนาด กรุณาใช้รูปอื่น");
    return blobToDataUrl(blob);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export default function InstallReportForm({ jobs, onSaved }: { jobs: EligibleJob[]; onSaved: () => Promise<void> }) {
  const [selectedId, setSelectedId] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const previewRefs = useRef<string[]>([]);
  const [message, setMessage] = useState("");
  const [success, setSuccess] = useState("");
  const [busy, setBusy] = useState(false);
  const selectedJob = jobs.find((job) => job.id === selectedId);

  useEffect(() => () => previewRefs.current.forEach((url) => URL.revokeObjectURL(url)), []);

  function chooseFiles(event: ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.currentTarget.files || []);
    setMessage("");
    if (selected.length > 5) {
      event.currentTarget.value = "";
      setFiles([]);
      previewRefs.current.forEach((url) => URL.revokeObjectURL(url));
      previewRefs.current = [];
      setPreviews([]);
      setMessage("แนบรูปภาพได้ไม่เกิน 5 รูป");
      return;
    }
    if (selected.some((file) => !/^(image\/(jpeg|png|webp))$/.test(file.type) || file.size > 20_000_000)) {
      event.currentTarget.value = "";
      setFiles([]);
      previewRefs.current.forEach((url) => URL.revokeObjectURL(url));
      previewRefs.current = [];
      setPreviews([]);
      setMessage("เลือกไฟล์ JPG, PNG หรือ WEBP ขนาดไม่เกิน 20 MB ต่อรูป");
      return;
    }
    previewRefs.current.forEach((url) => URL.revokeObjectURL(url));
    previewRefs.current = selected.map((file) => URL.createObjectURL(file));
    setFiles(selected);
    setPreviews(previewRefs.current);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    if (!selectedJob) { setMessage("กรุณาเลือกงานที่ติดตั้งเสร็จแล้ว"); return; }
    if (files.length < 1 || files.length > 5) { setMessage("กรุณาแนบรูปภาพ 1 ถึง 5 รูป"); return; }
    setBusy(true);
    setSuccess("");
    setMessage("กำลังปรับขนาดและบันทึกรูปภาพ…");
    try {
      const photos = await Promise.all(files.map(compressPhoto));
      if (photos.reduce((sum, photo) => sum + photo.length, 0) > 3_000_000) throw new Error("รูปภาพรวมมีขนาดใหญ่เกินไป กรุณาเลือกภาพที่เล็กลง");
      const response = await fetch("/api/reports/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jobId: selectedJob.id,
          specificationsChecked: form.get("specificationsChecked") === "on",
          neatnessChecked: form.get("neatnessChecked") === "on",
          warrantySealApplied: form.get("warrantySealApplied") === "on",
          computerType: form.get("computerType"),
          brand: form.get("brand"),
          photos,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "บันทึก Report ไม่สำเร็จ");
      setSuccess(`งาน ${data.jobNumber} ถูกบันทึกพร้อมรูปภาพแล้ว`);
      setMessage("");
      formElement.reset();
      setSelectedId("");
      setFiles([]);
      previewRefs.current.forEach((url) => URL.revokeObjectURL(url));
      previewRefs.current = [];
      setPreviews([]);
      await onSaved();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "บันทึก Report ไม่สำเร็จ กรุณาลองใหม่");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="settings-box mt-4" aria-labelledby="install-report-title">
      <h2 id="install-report-title" className="h4">Report Computer Install</h2>
      <p className="text-secondary">ส่งรายงานได้เฉพาะงานที่เสร็จสิ้นและมอบหมายให้บัญชีของคุณ</p>
      {success && <div className="alert alert-success" role="status">{success}</div>}
      {!jobs.length ? <p className="alert alert-light border" role="status">ไม่มีงานที่เสร็จแล้วและยังไม่มี Report</p> : <form className="work-form report-form" onSubmit={submit}>
        <div className="report-field">
          <label htmlFor="report-job">งานที่ติดตั้งเสร็จแล้ว</label>
          <select id="report-job" value={selectedId} onChange={(event) => setSelectedId(event.target.value)} required disabled={busy}>
            <option value="">เลือกงานที่ติดตั้งเสร็จแล้ว</option>
            {jobs.map((job) => <option key={job.id} value={job.id}>{job.jobNumber} · {job.jobName || "ไม่ระบุชื่องาน"}</option>)}
          </select>
          {selectedJob && <small className="report-hint" aria-live="polite">หัวหน้าช่าง: {selectedJob.supervisor} · ผู้ช่วย: {selectedJob.assistant || "ไม่ระบุ"} · แผนก: {selectedJob.departments || "ไม่ระบุ"} · Serial: {selectedJob.serialNumbers || "ไม่ระบุ"}</small>}
        </div>
        <fieldset className="report-checklist">
          <legend>รายการตรวจสอบ</legend>
          <label><input name="specificationsChecked" type="checkbox" required disabled={busy} /> ตรวจสอบสเปคคอมพิวเตอร์แล้ว</label>
          <label><input name="neatnessChecked" type="checkbox" required disabled={busy} /> ตรวจสอบความเรียบร้อยแล้ว</label>
          <label><input name="warrantySealApplied" type="checkbox" required disabled={busy} /> ติดวอยเรียบร้อยแล้ว</label>
        </fieldset>
        <div className="report-row">
          <div className="report-field"><label htmlFor="report-computer-type">รูปแบบคอมพิวเตอร์</label><input id="report-computer-type" name="computerType" maxLength={120} placeholder="Desktop, All-in-One, Notebook" required disabled={busy} /></div>
          <div className="report-field"><label htmlFor="report-brand">ยี่ห้อ</label><input id="report-brand" name="brand" maxLength={120} required disabled={busy} /></div>
        </div>
        <div className="report-field">
          <label htmlFor="report-photos">แนบรูปภาพ 1–5 รูป</label>
          <input id="report-photos" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" multiple required disabled={busy} onChange={chooseFiles} />
          <small className="report-hint">ระบบย่อรูปก่อนส่งเพื่อลดขนาดข้อมูล</small>
          <div className="report-photo-preview" aria-live="polite">{previews.map((url, index) => <figure key={url}><NextImage src={url} alt={`ตัวอย่างรูป ${index + 1}`} width={180} height={140} unoptimized style={{ objectFit: "cover" }} /><figcaption>{files[index]?.name}</figcaption></figure>)}</div>
        </div>
        {message && <p className="work-message" role={message.startsWith("กำลัง") ? "status" : "alert"}>{message}</p>}
        <button className="btn btn-primary" type="submit" disabled={busy || !jobs.length}>{busy ? "กำลังบันทึก…" : "บันทึก Report"}</button>
      </form>}
    </section>
  );
}
