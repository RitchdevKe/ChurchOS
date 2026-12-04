"use client";

import { Bell, ChevronDown, Menu, MessageSquare, Search } from "lucide-react";
import { Logo } from "./Logo";
import type { ShellTenant, ShellUser } from "./types";

/**
 * Top header: deep-ocean bar with rounded ("half-curved") bottom corners and
 * an Ocean border, thicker along the bottom edge.
 */
export function Header({
  tenant, user, onToggle, sidebarOpen,
}: { tenant: ShellTenant; user: ShellUser; onToggle: () => void; sidebarOpen: boolean }) {
  return (
    <header className="sticky top-0 z-30 rounded-b-3xl border-2 border-t-0 border-b-[5px] border-mint bg-ocean-900 text-white shadow-lg shadow-mint/20">
      <div className="flex h-16 items-center gap-3 px-3 sm:px-5">
        <button
          type="button" onClick={onToggle} aria-label={sidebarOpen ? "Hide menu" : "Show menu"} aria-expanded={sidebarOpen}
          className="rounded-lg p-2 text-ice hover:bg-ocean/60"
        >
          <Menu className="h-5 w-5" />
        </button>

        <div className="flex min-w-0 items-center gap-3">
          {tenant.logoUrl
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={tenant.logoUrl} alt="" width={40} height={40} className="h-10 w-10 rounded-xl bg-white object-contain p-0.5 ring-2 ring-mint/60" />
            : <Logo size={40} />}
          <div className="hidden min-w-0 leading-tight sm:block">
            <div className="truncate text-[13px] font-extrabold uppercase tracking-[0.14em]">{tenant.name}</div>
            <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-ice/70">Church OS</div>
          </div>
        </div>

        <div className="mx-auto hidden items-center gap-3 xl:flex">
          <button type="button" className="flex items-center gap-2 whitespace-nowrap rounded-xl border border-ocean bg-ocean-950/60 px-4 py-2 text-sm font-semibold"
            title="Reporting scope you are authorised for">
            <span className="h-2 w-2 rounded-full bg-mint" />
            {tenant.scopeLabel}
            <ChevronDown className="h-4 w-4 text-ice/70" />
          </button>
          <div className="whitespace-nowrap rounded-xl border border-ocean bg-ocean-950/60 px-6 py-2 text-lg font-black tracking-[0.3em] text-mint">
            CHURCH OS
          </div>
        </div>

        <div className="ml-auto flex items-center gap-2 sm:gap-3">
          <label className="relative hidden xl:block">
            <span className="sr-only">Quick search</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ice/60" />
            <input type="search" placeholder="Quick search..."
              className="w-64 rounded-full border border-ocean bg-ocean-950/60 py-2 pl-9 pr-4 text-sm text-white placeholder:text-ice/50 focus:border-mint focus:outline-none" />
          </label>
          <span className="hidden rounded-full border border-ocean bg-ocean-950/60 px-4 py-2 text-sm font-bold md:inline">{tenant.dateLabel}</span>
          <button type="button" aria-label="Messages" className="rounded-lg p-2 hover:bg-ocean/60"><MessageSquare className="h-5 w-5" /></button>
          <button type="button" aria-label="Notifications" className="relative rounded-lg p-2 hover:bg-ocean/60">
            <Bell className="h-5 w-5" />
            <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-mint" />
          </button>
          <span title={user.displayName} className="grid h-10 w-10 place-items-center rounded-full bg-mint text-sm font-extrabold text-ocean-950 ring-2 ring-ocean">
            {user.initials}
          </span>
        </div>
      </div>
    </header>
  );
}
