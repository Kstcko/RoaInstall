"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

type Notification = { id: string; title: string; body: string; href: string | null; createdAt: string; readAt: string | null };

export default function NotificationBell() {
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unread, setUnread] = useState(0);
  const [message, setMessage] = useState("");
  const [visible, setVisible] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch("/api/notifications", { cache: "no-store", signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "โหลดการแจ้งเตือนไม่สำเร็จ");
      setNotifications(data.notifications as Notification[]);
      setUnread(Number(data.unread) || 0);
      setMessage("");
    } catch (error) {
      if (!signal?.aborted) setMessage(error instanceof Error ? error.message : "โหลดการแจ้งเตือนไม่สำเร็จ");
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let interval = 0;
    async function checkSession() {
      try {
        const response = await fetch("/api/auth/session", { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (!response.ok || !data.user) return;
        setVisible(true);
        await load(controller.signal);
        interval = window.setInterval(() => void load(), 60_000);
      } catch {
        // The navigation remains usable if session or database is unavailable.
      }
    }
    void checkSession();
    return () => { controller.abort(); if (interval) window.clearInterval(interval); };
  }, [load]);

  async function markRead(id?: string) {
    try {
      const response = await fetch("/api/notifications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(id ? { id } : { all: true }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "อัปเดตการแจ้งเตือนไม่สำเร็จ");
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "อัปเดตการแจ้งเตือนไม่สำเร็จ");
    }
  }

  if (!visible) return null;
  return (
    <div className="position-relative">
      <button className="btn btn-outline-secondary position-relative" type="button" aria-label={`การแจ้งเตือน${unread ? ` มี ${unread} รายการที่ยังไม่อ่าน` : ""}`} aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <i className="bi bi-bell" aria-hidden="true" />
        {unread > 0 && <span className="position-absolute top-0 start-100 translate-middle badge rounded-pill bg-danger">{unread > 99 ? "99+" : unread}</span>}
      </button>
      {open && <section className="position-absolute end-0 top-100 bg-white border rounded shadow p-3 mt-2" style={{ width: "min(22rem, calc(100vw - 2rem))", zIndex: 1100 }} aria-label="รายการแจ้งเตือน">
        <div className="d-flex justify-content-between align-items-center gap-2"><strong>การแจ้งเตือน</strong><button className="btn btn-sm btn-link" type="button" disabled={!unread} onClick={() => void markRead()}>อ่านทั้งหมด</button></div>
        {message && <p className="small text-danger mb-2" role="alert">{message}</p>}
        <div className="d-grid gap-2 mt-2" style={{ maxHeight: "60vh", overflowY: "auto" }}>
          {notifications.map((item) => <Link key={item.id} className={`text-decoration-none border rounded p-2${item.readAt ? " text-secondary" : " text-dark bg-light"}`} href={item.href?.startsWith("/") && !item.href.startsWith("//") ? item.href : "/"} onClick={() => { if (!item.readAt) void markRead(item.id); setOpen(false); }}>
            <strong className="d-block">{item.title}</strong><span className="small">{item.body}</span><small className="d-block text-secondary mt-1">{String(item.createdAt).slice(0, 16)}</small>
          </Link>)}
          {!notifications.length && <p className="small text-secondary mb-0">{message ? "ยังไม่สามารถโหลดรายการได้" : "ไม่มีการแจ้งเตือน"}</p>}
        </div>
      </section>}
    </div>
  );
}
