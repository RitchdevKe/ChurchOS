"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { STARTS, backTo } from "./nav";

const KEY = "cos-came-from";
const read = () => { try { return sessionStorage.getItem(KEY); } catch { return null; } };
const write = (v: string | null) => { try { if (v) sessionStorage.setItem(KEY, v); else sessionStorage.removeItem(KEY); } catch { /* private mode: no back button after a reload */ } };

/** Remembers the start page someone set out from. Opening a page from the menu forgets it. */
export function useOrigin() {
  const pathname = usePathname();
  const [origin, setOrigin] = useState<string | null>(null);
  const menu = useRef(false);
  useEffect(() => {
    if (pathname in STARTS) write(pathname);
    else if (menu.current) write(null);
    menu.current = false;
    setOrigin(read());
  }, [pathname]);
  const viaMenu = useCallback((e: React.MouseEvent<HTMLAnchorElement>) => { if (e.currentTarget.pathname !== pathname) menu.current = true; }, [pathname]);
  return { origin, viaMenu };
}

export function BackLink({ origin }: { origin: string | null }) {
  const pathname = usePathname();
  const back = backTo(pathname, origin);
  if (!back) return null;
  return (
    <div className={`print:hidden mb-3 ${pathname in STARTS ? "mx-auto max-w-4xl" : ""}`}>
      <Link href={back.href} className="inline-flex min-h-11 items-center gap-2 rounded-xl border-2 border-ocean/20 bg-white px-3.5 text-sm font-bold text-ocean hover:border-ocean/50 lg:min-h-9">
        <ArrowLeft aria-hidden className="h-4 w-4" />Back to {back.label}
      </Link>
    </div>
  );
}
