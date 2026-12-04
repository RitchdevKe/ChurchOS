"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { ChevronDown, Lock, LogOut } from "lucide-react";
import { Icon } from "./Icon";
import type { NavModule, ShellUser } from "./types";

/** Sidebar: rounded card with an Ocean border and an Ocean scrollbar. */
export function Sidebar({
  nav, user, open, signOut, onNavigate,
}: { nav: NavModule[]; user: ShellUser; open: boolean; signOut: () => Promise<void>; onNavigate: () => void }) {
  const pathname = usePathname();
  const activeId = nav.find((m) => pathname === m.href || pathname.startsWith(m.href + "/"))?.id;
  const [expanded, setExpanded] = useState<string | null>(activeId ?? nav[0]?.id ?? null);

  if (!open) return null;

  return (
    <aside className="fixed left-0 top-[69px] bottom-0 z-20 flex w-[232px] shrink-0 flex-col overflow-hidden rounded-r-2xl border-[4px] border-mint bg-ocean-900 text-ice shadow-xl shadow-ocean/20 lg:sticky lg:bottom-auto lg:h-[calc(100vh-69px)]">
      <nav aria-label="Modules" className="ocean-scroll min-h-0 flex-1 overflow-y-scroll py-3 pl-2 pr-1">
        <ul className="space-y-1">
          {nav.map((m) => {
            const isOpen = expanded === m.id;
            const isActive = activeId === m.id;
            return (
              <li key={m.id}>
                <button
                  type="button" aria-expanded={isOpen}
                  onClick={() => setExpanded(isOpen ? null : m.id)}
                  className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[12px] font-bold uppercase tracking-wide transition
                    ${isOpen || isActive ? "bg-ocean text-white" : "text-ice/85 hover:bg-ocean/50 hover:text-white"}`}
                >
                  <Icon name={m.icon} className={`h-[18px] w-[18px] ${isActive ? "text-mint" : ""} ${m.locked ? "opacity-50" : ""}`} />
                  <span className={`flex-1 ${m.locked ? "opacity-60" : ""}`}>{m.label}</span>
                  {m.locked && <Lock aria-label="No access with your role" className="h-3.5 w-3.5 text-ice/50" />}
                  <ChevronDown className={`h-4 w-4 transition-transform ${isOpen ? "rotate-180" : ""}`} />
                </button>
                {isOpen && (
                  <ul className="mt-1 mb-2 ml-1 space-y-0.5 rounded-xl border border-ocean/80 bg-ocean-950/40 p-1.5">
                    {m.subs.map((s) => {
                      const current = pathname === s.href;
                      return (
                        <li key={s.href}>
                          <Link
                            href={s.href} onClick={onNavigate} aria-current={current ? "page" : undefined}
                            className={`flex items-center justify-between gap-2 rounded-lg py-1.5 pl-7 pr-2 text-[12.5px] font-semibold transition
                              ${current ? "bg-ocean/70 text-mint" : "text-ice/70 hover:bg-ocean/40 hover:text-white"}`}
                          >
                            <span className={s.locked ? "opacity-50" : ""}>{s.label}</span>
                            {s.locked && <Lock aria-label="No access with your role" className="h-3 w-3 shrink-0 text-ice/40" />}
                          </Link>
                        </li>
                      );
                    })}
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
          <button type="submit" aria-label="Sign out" className="rounded-lg p-2 text-ice/80 hover:bg-ocean hover:text-white">
            <LogOut className="h-[18px] w-[18px]" />
          </button>
        </form>
      </div>
    </aside>
  );
}
