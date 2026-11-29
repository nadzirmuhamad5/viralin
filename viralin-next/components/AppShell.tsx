"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { TOOLS } from "@/lib/tools";

const LIVE = TOOLS.filter((t) => t.live);

/** Kerangka aplikasi: sidebar navigasi (desktop) + topbar burger (mobile).
 *  Menggantikan sitehead topbar lama — semua halaman berbagi satu shell. */
export default function AppShell({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  const close = () => setOpen(false);

  const nl = (href: string, icon: string, label: string) => (
    <Link key={href} href={href} onClick={close} className={`navlink${path === href ? " on" : ""}`}>
      <span className="ic">{icon}</span>
      <span>{label}</span>
    </Link>
  );

  return (
    <div className="shell">
      <aside className={`side${open ? " open" : ""}`}>
        <Link className="side-brand" href="/" onClick={close}>
          <span className="logo-ico">⚡</span> <span className="brand-grad">Clip Flow</span>
        </Link>
        <div className="side-group">Menu</div>
        {nl("/", "🏠", "Beranda")}
        <div className="side-group">Tools</div>
        {LIVE.map((t) => nl(`/fitur/${t.id}`, t.icon, t.name))}
        {nl("/pengaturan", "⚙️", "Pengaturan")}
        <div className="side-foot">Demo edukasi — bukan produk komersial.</div>
      </aside>
      {open && <div className="scrim open" onClick={close} />}
      <div className="maincol">
        <div className="topbar">
          <button className="burger" onClick={() => setOpen(!open)} aria-label="Buka menu">
            ☰
          </button>
          <span className="tb-brand">
            <span className="logo-ico">⚡</span> <span className="brand-grad">Clip Flow</span>
          </span>
        </div>
        <main>{children}</main>
        <footer className="sitefoot">
          <p>
            <b>Clip Flow (demo edukasi)</b> — alur klipers.pro dengan stack gratis: yt-dlp ·
            faster-whisper · ffmpeg · edge-tts · GLM (z-ai).
          </p>
          <p className="dim">
            Jalankan sendiri: lihat README di repo. YouTube/TikTok dari IP data center butuh
            cookies / proxy residential.
          </p>
        </footer>
      </div>
    </div>
  );
}
