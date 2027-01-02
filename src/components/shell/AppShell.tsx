"use client";

import { useEffect, useState } from "react";
import { BackLink, useOrigin } from "./BackLink";
import { BottomNav } from "./BottomNav";
import { Header } from "./Header";
import { NoticePopup, useNotices } from "./NoticePopup";
import { QuickTabs } from "./QuickTabs";
import { Sidebar } from "./Sidebar";
import type { NavGroup, ShellCounts, ShellTenant, ShellUser } from "./types";

/**
 * The frame around every page. Phones get a bottom bar with the few things people do daily and a
 * slide-over menu for the rest; wide screens get the sidebar. Without `counts` (the dev preview)
 * the shell does not check for notifications.
 */
export function AppShell({
  nav, user, tenant, signOut, children, counts, canRequest = false, hasDesk = false,
}: {
  nav: NavGroup[];
  user: ShellUser;
  tenant: ShellTenant;
  signOut: () => Promise<void>;
  children: React.ReactNode;
  counts?: ShellCounts;
  canRequest?: boolean;
  /** Works on service requests sent to a department. */
  hasDesk?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [wide, setWide] = useState(true);
  const { live, popup, dismiss } = useNotices(counts);
  // The sidebar is open on wide screens; on phones it slides over the page when asked for.
  useEffect(() => {
    const query = window.matchMedia("(min-width: 1024px)");
    const apply = () => { setWide(query.matches); setOpen(query.matches); };
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);
  const { origin, viaMenu } = useOrigin();
  const closeOnPhone = () => { if (!wide) setOpen(false); };
  const leave = (e: React.MouseEvent<HTMLAnchorElement>) => { viaMenu(e); closeOnPhone(); };
  return (
    <div className="min-h-screen">
      <Header tenant={tenant} user={user} unread={live.unread} onToggle={() => setOpen((v) => !v)} sidebarOpen={open} />
      <div className="flex items-start">
        {open && !wide && <button type="button" aria-label="Close menu" onClick={closeOnPhone} className="fixed inset-0 z-10 bg-ocean-950/50" />}
        <Sidebar nav={nav} user={user} open={open} signOut={signOut} onNavigate={leave} waiting={live.waiting} />
        <main className="min-w-0 flex-1 px-4 pb-28 pt-4 sm:px-6 sm:pt-5 lg:pb-6">
          <BackLink origin={origin} />
          <QuickTabs waiting={live.waiting} unread={live.unread} canRequest={canRequest} hasDesk={hasDesk} />
          {children}
        </main>
      </div>
      <BottomNav home={nav[0].links[0]} waiting={live.waiting} canRequest={canRequest} menuOpen={open && !wide} onMenu={() => setOpen((v) => !v)} onNavigate={leave} />
      {popup && <NoticePopup notice={popup} onLater={dismiss} />}
    </div>
  );
}
