"use client";

import { useState } from "react";
import { Header } from "./Header";
import { Sidebar } from "./Sidebar";
import type { NavModule, ShellTenant, ShellUser } from "./types";

export function AppShell({
  nav, user, tenant, signOut, children,
}: {
  nav: NavModule[];
  user: ShellUser;
  tenant: ShellTenant;
  signOut: () => Promise<void>;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(true);
  return (
    <div className="min-h-screen">
      <Header tenant={tenant} user={user} onToggle={() => setOpen((v) => !v)} sidebarOpen={open} />
      <div className="flex items-start">
        <Sidebar nav={nav} user={user} open={open} signOut={signOut} onNavigate={() => {
          if (typeof window !== "undefined" && window.innerWidth < 1024) setOpen(false);
        }} />
        <main className="min-w-0 flex-1 px-4 pb-6 pt-5 sm:px-6">{children}</main>
      </div>
    </div>
  );
}
