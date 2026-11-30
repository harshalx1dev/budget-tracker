"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { locate, SECTIONS } from "@/lib/sections";

/** The pages inside the section you are in. */
export function SectionTabs() {
  const { section, tab } = locate(usePathname());
  const here = SECTIONS.find((s) => s.id === section);
  if (!here || !here.tabs.length) return null;
  return (
    <nav className="subnav section-tabs" aria-label={`${here.label} pages`}>
      {here.tabs.map((t) => <Link key={t.href} href={t.href} className="pill" aria-current={tab === t.href ? "page" : undefined}>{t.label}</Link>)}
    </nav>
  );
}
