"use client";

import Link from "next/link";
import { Bell, Menu } from "lucide-react";
import { Logo } from "./Logo";
import type { ShellTenant, ShellUser } from "./types";

/**
 * Top header: deep-ocean bar with rounded ("half-curved") bottom corners and
 * an Ocean border, thicker along the bottom edge.
 */
export function Header({
  tenant, user, onToggle, sidebarOpen, unread = 0,
}: { unread?: number; tenant: ShellTenant; user: ShellUser; onToggle: () => void; sidebarOpen: boolean }) {
  return (
    <header className="print:hidden sticky top-0 z-30 rounded-b-3xl border-2 border-t-0 border-b-[5px] border-mint bg-ocean-900 text-white shadow-lg shadow-mint/20">
      <div className="flex h-14 items-center gap-2 px-2 sm:h-16 sm:gap-3 sm:px-5">
        <button
          type="button" onClick={onToggle} aria-label={sidebarOpen ? "Hide menu" : "Show menu"} aria-expanded={sidebarOpen}
          className="hidden h-11 w-11 place-items-center rounded-lg text-ice hover:bg-ocean/60 lg:grid"
        >
          <Menu className="h-5 w-5" />
        </button>

        <Link href="/home" className="flex min-w-0 items-center gap-2.5 sm:gap-3">
          {tenant.logoUrl
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={tenant.logoUrl} alt="" width={40} height={40} className="h-10 w-10 rounded-xl bg-white object-contain p-0.5 ring-2 ring-mint/60" />
            : <Logo size={40} />}
          <div className="min-w-0 leading-tight">
            <div className="truncate text-xs font-extrabold uppercase tracking-[0.08em] sm:text-[13px] sm:tracking-[0.14em]">{tenant.name}</div>
            <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-ice/70">Church OS</div>
          </div>
        </Link>

        <div className="ml-auto flex items-center gap-1.5 sm:gap-3">
          <span className="hidden max-w-56 items-center gap-2 truncate rounded-xl border border-ocean bg-ocean-950/60 px-4 py-2 text-sm font-semibold lg:flex"
            title="What your role covers">
            <span className="h-2 w-2 shrink-0 rounded-full bg-mint" />{tenant.scopeLabel}
          </span>
          <span className="hidden rounded-full border border-ocean bg-ocean-950/60 px-4 py-2 text-sm font-bold md:inline">{tenant.dateLabel}</span>
          <Link href="/notifications" aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"} className="relative grid h-11 w-11 place-items-center rounded-lg hover:bg-ocean/60">
            <Bell className="h-5 w-5" />
            {unread > 0 && <span className="absolute right-0.5 top-0.5 grid h-5 min-w-5 place-items-center rounded-full bg-mint px-1 text-[11px] font-extrabold text-ocean-950">{unread > 99 ? "99+" : unread}</span>}
          </Link>
          <span title={user.displayName} className="hidden h-10 w-10 place-items-center rounded-full bg-mint text-sm sm:grid font-extrabold text-ocean-950 ring-2 ring-ocean">
            {user.initials}
          </span>
        </div>
      </div>
    </header>
  );
}
