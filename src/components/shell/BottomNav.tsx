"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CirclePlus, ClipboardList, LayoutDashboard, Menu, SquareCheckBig, type LucideIcon } from "lucide-react";
import type { NavLink } from "./types";

/** Phone bottom bar: the daily actions within reach of a thumb. */
export function BottomNav({ home, waiting, canRequest, menuOpen, onMenu, onNavigate }: {
  /** The first page in this person's menu: Overview, or Quick stats without the Dashboard. */
  home: NavLink; waiting: number; canRequest: boolean; menuOpen: boolean; onMenu: () => void; onNavigate: (e: React.MouseEvent<HTMLAnchorElement>) => void;
}) {
  const pathname = usePathname();
  const items: { href: string; label: string; icon: LucideIcon; count?: number; active: boolean }[] = [
    { href: home.href, label: home.label, icon: LayoutDashboard, active: pathname === home.href },
    ...(canRequest ? [
      { href: "/requests/new", label: "Request", icon: CirclePlus, active: ["/requests/new", "/requests/vehicle", "/requests/service/new"].includes(pathname) },
      { href: "/requests", label: "My requests", icon: ClipboardList, active: pathname === "/requests" },
    ] : []),
    { href: "/approvals", label: "Approvals", icon: SquareCheckBig, count: waiting, active: pathname === "/approvals" },
  ];
  const cell = "relative flex min-h-16 flex-1 flex-col items-center justify-center gap-1 text-[11px] font-bold";
  return (
    <nav aria-label="Main" className="print:hidden fixed inset-x-0 bottom-0 z-30 flex border-t-[3px] border-mint bg-ocean-900 pb-[env(safe-area-inset-bottom)] text-ice lg:hidden">
      {items.map((i) => (
        <Link key={i.href} href={i.href} onClick={onNavigate} aria-current={i.active ? "page" : undefined}
          className={`${cell} ${i.active && !menuOpen ? "text-mint" : "text-ice/80"}`}>
          <i.icon aria-hidden className="h-[22px] w-[22px]" />
          {i.label}
          {!!i.count && <span className="absolute left-1/2 top-1.5 ml-2 grid h-5 min-w-5 place-items-center rounded-full bg-mint px-1 text-[11px] font-extrabold text-ocean-950">{i.count}</span>}
        </Link>
      ))}
      <button type="button" onClick={onMenu} aria-expanded={menuOpen} className={`${cell} ${menuOpen ? "text-mint" : "text-ice/80"}`}>
        <Menu aria-hidden className="h-[22px] w-[22px]" />Menu
      </button>
    </nav>
  );
}
