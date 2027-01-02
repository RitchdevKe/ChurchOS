"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { LogOut } from "lucide-react";
import { Icon } from "./Icon";
import { currentHref } from "./nav";
import type { NavGroup, ShellUser } from "./types";

/** Sidebar: each module with its pages always listed below it. */
export function Sidebar({
  nav, user, open, signOut, onNavigate, waiting,
}: { /** Approvals waiting for this person, shown on Quick stats. */ waiting: number; nav: NavGroup[]; user: ShellUser; open: boolean; signOut: () => Promise<void>; onNavigate: (e: React.MouseEvent<HTMLAnchorElement>) => void }) {
  const current = currentHref(nav, usePathname());
  const list = useRef<HTMLElement>(null);
  // The list is longer than the screen: keep the current page in view without moving the page itself.
  useEffect(() => {
    const box = list.current, link = box?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!box || !link) return;
    const top = link.getBoundingClientRect().top - box.getBoundingClientRect().top;
    if (top < 0 || top > box.clientHeight - link.offsetHeight) box.scrollTop += top - box.clientHeight / 2;
  }, [open, current]);

  if (!open) return null;

  return (
    <aside className="print:hidden fixed left-0 top-[61px] bottom-[calc(4rem+env(safe-area-inset-bottom))] z-20 flex w-[min(300px,88vw)] sm:top-[69px] lg:w-[232px] shrink-0 flex-col overflow-hidden rounded-r-2xl border-[4px] border-mint bg-ocean-900 text-ice shadow-xl shadow-ocean/20 lg:sticky lg:bottom-auto lg:h-[calc(100vh-69px)]">
      <nav ref={list} aria-label="Menu" className="ocean-scroll min-h-0 flex-1 overflow-y-auto px-2 py-3">
        <ul className="space-y-3">
          {nav.map((g) => (
            <li key={g.id}>
              <h2 id={`menu-${g.id}`} className="flex items-center gap-2.5 px-2.5 py-1.5 text-sm font-extrabold text-white">
                <Icon name={g.icon} className={`h-[18px] w-[18px] ${g.links.some((l) => l.href === current) ? "text-mint" : ""}`} />
                {g.label}
              </h2>
              <ul aria-labelledby={`menu-${g.id}`} className="ml-[1.1rem] space-y-0.5 border-l-2 border-ocean pl-2">
                {g.links.map((l) => (
                  <li key={l.href}>
                    <Link href={l.href} onClick={onNavigate} aria-current={current === l.href ? "page" : undefined}
                      className={`flex min-h-11 items-center rounded-lg px-2.5 text-sm font-semibold lg:min-h-8 lg:text-[13px]
                        ${current === l.href ? "bg-ocean text-mint" : "text-ice/80 hover:bg-ocean/40 hover:text-white"}`}>
                      <span className="flex-1">{l.label}</span>
                      {l.href === "/home" && waiting > 0 && <span aria-label={`${waiting} waiting for you`} className="rounded-full bg-mint px-2 py-0.5 text-xs font-extrabold text-ocean-950">{waiting}</span>}
                    </Link>
                  </li>
                ))}
              </ul>
            </li>
          ))}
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
