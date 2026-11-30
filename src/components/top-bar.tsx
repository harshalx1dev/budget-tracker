"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Landmark, LayoutDashboard, LogOut, ReceiptText, Search, Settings, Target } from "lucide-react";
import { LogoMark, Wordmark } from "./logo";
import { BRAND } from "@/lib/brand";
import { authClient } from "@/lib/auth-client";
import { hideLoading, showLoading } from "@/lib/loading";
import { locate, SECTIONS } from "@/lib/sections";
import { ThemeToggle } from "./theme-toggle";

const ICONS = { home: LayoutDashboard, activity: ReceiptText, plan: Target, money: Landmark };

function Brand() {
  return (
    <Link href="/app" className="wordmark" aria-label={`${BRAND.name}, home`}>
      <LogoMark size={26} />
      <Wordmark />
    </Link>
  );
}

export function TopBar() {
  const path = usePathname();
  const router = useRouter();
  const { section } = locate(path);
  const current = (id: string) => (section === id ? "page" : undefined);
  const settings = path === "/app/settings" ? "page" : undefined;
  const signOut = async () => { showLoading(); try { await authClient.signOut(); router.push("/login"); router.refresh(); } catch { hideLoading(); } };
  const openPalette = () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));

  return (
    <>
      <aside className="sidebar">
        <Brand />
        <nav className="side-nav" aria-label="Main">
          {SECTIONS.map(({ id, href, label }) => { const Icon = ICONS[id]; return <Link key={id} href={href} className="side-link" aria-current={current(id)}><Icon size={18} aria-hidden />{label}</Link>; })}
          <Link href="/app/settings" className="side-link" aria-current={settings}><Settings size={18} aria-hidden />Settings</Link>
        </nav>
        <div className="sidebar__foot">
          <button type="button" className="side-btn" onClick={openPalette}><Search size={18} aria-hidden />Search<kbd>Ctrl K</kbd></button>
          <ThemeToggle variant="side" />
          <button type="button" className="side-btn" onClick={signOut}><LogOut size={18} aria-hidden />Sign out</button>
        </div>
      </aside>

      <header className="mbar">
        <Brand />
        <span className="head-actions">
          <ThemeToggle />
          <Link href="/app/settings" className="icon-btn" aria-label="Settings" aria-current={settings}><Settings size={18} aria-hidden /></Link>
          <button type="button" className="icon-btn" aria-label="Sign out" onClick={signOut}><LogOut size={18} aria-hidden /></button>
        </span>
      </header>

      <nav className="tabbar" aria-label="Main">
        {SECTIONS.map(({ id, href, label }) => { const Icon = ICONS[id]; return <Link key={id} href={href} className="tab" aria-current={current(id)}><Icon size={20} aria-hidden /><span>{label}</span></Link>; })}
      </nav>
    </>
  );
}
