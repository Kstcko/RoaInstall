"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { useRouter } from "next/navigation";
import NotificationBell from "./NotificationBell";

export default function HomeNavbar() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const router = useRouter();

  useEffect(() => {
    const handleScroll = () => setScrolled(window.scrollY > 30);

    handleScroll();
    window.addEventListener("scroll", handleScroll, { passive: true });

    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    async function loadSession() {
      try {
        const response = await fetch("/api/auth/session", { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (!controller.signal.aborted) setSignedIn(Boolean(data.user));
      } catch {
        if (!controller.signal.aborted) setSignedIn(false);
      }
    }
    void loadSession();
    return () => controller.abort();
  }, []);

  async function logout() {
    setLoggingOut(true);
    try {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error("Logout failed");
      setSignedIn(false);
      closeMenu();
      router.refresh();
    } catch {
      router.refresh();
    } finally {
      setLoggingOut(false);
    }
  }

  const closeMenu = () => setMenuOpen(false);

  return (
    <nav className={`navbar navbar-expand-lg i-top fixed-top${scrolled ? " scrolled" : ""}`}>
      <div className="container">
        <Link
          className="navbar-brand brand i-brand"
          href="/"
          aria-label="Rayong OA and Service หน้าหลัก"
          onClick={closeMenu}
        >
          <Image
            src="https://www.rayong-oa.com/logo/Logo-ROA_old.png"
            alt="Rayong OA and Service"
            width={360}
            height={96}
            priority
          />
        </Link>

        <button
          className={`navbar-toggler i-menu${menuOpen ? " active" : ""}`}
          type="button"
          aria-label="เปิดหรือปิดเมนูนำทาง"
          aria-controls="mainNav"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((value) => !value)}
        >
          <span className="bar" />
          <span className="bar" />
          <span className="bar" />
        </button>

        <div
          id="mainNav"
          className={`collapse navbar-collapse${menuOpen ? " show" : ""}`}
        >
          <ul className="navbar-nav i-nav">
            <li className="nav-item">
              <Link className="nav-link active" href="/" onClick={closeMenu}>
                หน้าแรก
              </Link>
            </li>
            <li className="nav-item">
              <Link className="nav-link" href="/install" onClick={closeMenu}>
                Install
              </Link>
            </li>
            <li className="nav-item">
              <NotificationBell />
            </li>
            <li className="nav-item">
              <Link className="nav-link" href="/profile" onClick={closeMenu}>
                โปรไฟล์
              </Link>
            </li>
            <li className="nav-item">
              {signedIn ? <button className="nav-link border-0 bg-transparent" type="button" onClick={() => void logout()} disabled={loggingOut}>{loggingOut ? "กำลังออกจากระบบ…" : "ออกจากระบบ"}</button> : <Link className="nav-link" href="/login" onClick={closeMenu}>ลงชื่อเข้าใช้</Link>}
            </li>
          </ul>
        </div>
      </div>
    </nav>
  );
}
