"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/** The features of Dashboard > Quick stats. Each keeps its own address; the tabs show on those pages only. */
export function QuickTabs({ waiting, unread, canRequest, hasDesk }: { waiting: number; unread: number; canRequest: boolean; hasDesk: boolean }) {
  const pathname = usePathname();
  const tabs: { href: string; label: string; count?: number }[] = [
    { href: "/home", label: "Quick stats" },
    ...(canRequest ? [{ href: "/requests", label: "My requests" }] : []),
    ...(hasDesk ? [{ href: "/requests/desk", label: "Department desk" }] : []),
    { href: "/approvals", label: "Approvals", count: waiting },
    { href: "/notifications", label: "Notifications", count: unread },
  ];
  if (!tabs.some((t) => t.href === pathname)) return null;
  return (
    <nav aria-label="Quick stats features" className="mx-auto mb-5 flex max-w-4xl gap-1 overflow-x-auto rounded-2xl border-2 border-ocean/20 bg-white p-1.5 print:hidden">
      {tabs.map((t) => {
        const here = t.href === pathname;
        return (
          <Link key={t.href} href={t.href} aria-current={here ? "page" : undefined}
            ref={here ? (el) => { const bar = el?.parentElement; if (el && bar) bar.scrollLeft = el.offsetLeft - bar.offsetLeft - 24; } : undefined}
            className={`flex min-h-11 shrink-0 items-center gap-2 rounded-xl px-3.5 text-sm font-bold lg:min-h-9 ${here ? "bg-ocean text-white" : "text-ocean/80 hover:bg-ice"}`}>
            {t.label}
            {!!t.count && <span className="rounded-full bg-mint px-2 py-0.5 text-xs font-extrabold text-ocean-950">{t.count}</span>}
          </Link>
        );
      })}
    </nav>
  );
}
