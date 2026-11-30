
// ไฟล์นี้คือโครงหลักของหน้าเว็บ (root layout)
// ใส่ฟอนต์และไฟล์ CSS ที่ใช้เหมือนกันทุกหน้า
import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import "./legacy-custom.css";
import "./legacy-index.css";
import "./legacy-services.css";
import "./legacy-login.css";
import "./legacy-profile.css";
import "./legacy-register.css";
import "./legacy-report.css";
import "./legacy-staff.css";
import "./legacy-work.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "RoaInstall | Install Management",
  description: "ระบบบริหารจัดการงานติดตั้ง",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="th" className={`${geistSans.variable} ${geistMono.variable}`}>
      <head>
        <link href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css" rel="stylesheet" />
        <link href="https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.3/font/bootstrap-icons.css" rel="stylesheet" />
      </head>
      <body>{children}</body>
    </html>
  );
}
