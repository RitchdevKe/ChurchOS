"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Bell, ChevronDown, ClipboardList, House, Inbox, LogOut, SquareCheckBig, type LucideIcon } from "lucide-react";
import { Icon } from "./Icon";
import { currentHref, under } from "./nav";
import type { NavGroup, ShellCounts, ShellUser } from "./types";

/** Sidebar: daily shortcuts, then links grouped by the work they belong to. The group in use stays open. */
export function Sidebar({
  nav, user, open, signOut, onNavigate, counts, canRequest, hasDesk,
}: { counts: ShellCounts; canRequest: boolean; hasDesk: boolean; nav: NavGroup[]; user: ShellUser; open: boolean; signOut: () => Promise<void>; onNavigate: () => void }) {
  const pathname = usePathname();
  const current = currentHref(nav, pathname);
  const activeId = nav.find((g) => g.links.some((l) => l.href === current))?.id ?? null;
  const [expanded, setExpanded] = useState<string | null>(activeId);
  useEffect(() => { if (activeId) setExpanded(activeId); }, [activeId]);
  // Someone with only a few links sees them all, with nothing to open first.
  const short = nav.reduce((n, g) => n + g.links.length, 0) <= 8;
  const shortcuts: { href: string; label: string; icon: LucideIcon; count?: number }[] = [
    { href: "/home", label: "Home", icon: House },
    ...(canRequest ? [{ href: "/requests", label: "My requests", icon: ClipboardList }] : []),
    ...(hasDesk ? [{ href: "/requests/desk", label: "Department desk", icon: Inbox }] : []),
    { href: "/approvals", label: "Approvals", icon: SquareCheckBig, count: counts.waiting },
    { href: "/notifications", label: "Notifications", icon: Bell, count: counts.unread },
  ];

  if (!open) return null;

  return (
    <aside className="print:hidden fixed left-0 top-[61px] bottom-[calc(4rem+env(safe-area-inset-bottom))] z-20 flex w-[min(300px,88vw)] sm:top-[69px] lg:w-[232px] shrink-0 flex-col overflow-hidden rounded-r-2xl border-[4px] border-mint bg-ocean-900 text-ice shadow-xl shadow-ocean/20 lg:sticky lg:bottom-auto lg:h-[calc(100vh-69px)]">
      <nav aria-label="Menu" className="ocean-scroll min-h-0 flex-1 overflow-y-auto px-2 py-3">
        <ul className="mb-3 space-y-0.5 border-b border-ocean pb-3">
          {shortcuts.map((s) => {
            const here = under(pathname, s.href) && !(s.href === "/requests" && under(pathname, "/requests/desk"));
            return (
              <li key={s.href}>
                <Link href={s.href} onClick={onNavigate} aria-current={here ? "page" : undefined}
                  className={`flex min-h-11 items-center gap-2.5 rounded-xl px-2.5 text-sm font-bold lg:min-h-9 ${here ? "bg-ocean text-white" : "text-ice/85 hover:bg-ocean/50 hover:text-white"}`}>
                  <s.icon aria-hidden className={`h-[18px] w-[18px] ${here ? "text-mint" : ""}`} />
                  <span className="flex-1">{s.label}</span>
                  {!!s.count && <span className="rounded-full bg-mint px-2 py-0.5 text-xs font-extrabold text-ocean-950">{s.count}</span>}
                </Link>
              </li>
            );
          })}
        </ul>
        <ul className="space-y-1">
          {nav.map((g) => {
            const isOpen = short || expanded === g.id;
            const heading = (
              <>
                <Icon name={g.icon} className={`h-[18px] w-[18px] ${activeId === g.id ? "text-mint" : ""}`} />
                <span className="flex-1">{g.label}</span>
              </>
            );
            const headingCls = "flex min-h-11 w-full items-center gap-2.5 rounded-xl px-2.5 text-left text-sm font-bold lg:min-h-9";
            return (
              <li key={g.id}>
                {short ? <div className={`${headingCls} text-white`}>{heading}</div> : (
                  <button type="button" aria-expanded={isOpen} aria-controls={`menu-${g.id}`} onClick={() => setExpanded(isOpen ? null : g.id)}
                    className={`${headingCls} ${isOpen || activeId === g.id ? "text-white" : "text-ice/85"} hover:bg-ocean/50 hover:text-white`}>
                    {heading}
                    <ChevronDown aria-hidden className={`h-4 w-4 transition-transform ${isOpen ? "rotate-180" : ""}`} />
                  </button>
                )}
                {isOpen && (
                  <ul id={`menu-${g.id}`} className="mb-2 ml-[1.1rem] space-y-0.5 border-l-2 border-ocean pl-2">
                    {g.links.map((l) => (
                      <li key={l.href}>
                        <Link href={l.href} onClick={onNavigate} aria-current={current === l.href ? "page" : undefined}
                          className={`flex min-h-11 items-center rounded-lg px-2.5 text-sm font-semibold lg:min-h-8 lg:text-[13px]
                            ${current === l.href ? "bg-ocean text-mint" : "text-ice/80 hover:bg-ocean/40 hover:text-white"}`}>
                          {l.label}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="flex items-center gap-2.5 border-t-2 border-mint/60 bg-ocean-950/50 px-3 py-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-mint text-xs font-extrabold text-ocean-950">{user.initials}</span>
        <div className="min-w-0 flex-1 leading-tight">
          <div className="truncate text-sm font-bold text-white">{user.displayName}</div>
          <div className="truncate text-xs text-ice/60">{user.email}</div>
        </div>
        <form action={signOut}>
          <button type="submit" aria-label="Sign out" className="grid h-11 w-11 place-items-center rounded-lg text-ice/80 hover:bg-ocean hover:text-white">
            <LogOut className="h-[18px] w-[18px]" />
          </button>
        </form>
      </div>
    </aside>
  );
}
