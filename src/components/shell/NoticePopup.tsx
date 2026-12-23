"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { BellRing } from "lucide-react";
import type { ShellCounts } from "./types";

type Notice = { id: string; title: string; body: string; href: string };
const EVERY_MS = 20_000;
const SEEN = "cos-seen-notices";

const seen = (): string[] => { try { return JSON.parse(sessionStorage.getItem(SEEN) ?? "[]"); } catch { return []; } };
const markSeen = (id: string) => { try { sessionStorage.setItem(SEEN, JSON.stringify([...seen().slice(-99), id])); } catch { /* private mode: it may pop up again */ } };

/**
 * Keeps the badges fresh and picks the next decision to pop up. Checks every 20 seconds while the
 * page is visible, and at once when the person comes back to it.
 */
export function useNotices(initial?: ShellCounts) {
  const pathname = usePathname();
  const [live, setLive] = useState<ShellCounts>(initial ?? { unread: 0, waiting: 0 });
  const [popup, setPopup] = useState<Notice | null>(null);
  const enabled = !!initial;
  useEffect(() => { if (initial) setLive({ unread: initial.unread, waiting: initial.waiting }); }, [initial]);

  const check = useCallback(async () => {
    if (document.visibilityState !== "visible") return;
    try {
      const r = await fetch("/api/notifications", { cache: "no-store", redirect: "error" });
      if (!r.ok) return;
      const data = await r.json() as ShellCounts & { ask: Notice[] };
      setLive({ unread: data.unread, waiting: data.waiting });
      const done = seen();
      const next = data.ask.find((n) => !done.includes(n.id) && n.href !== window.location.pathname) ?? null;
      setPopup((now) => (now && data.ask.some((n) => n.id === now.id) ? now : next));
    } catch { /* offline: try again next time */ }
  }, []);
  useEffect(() => {
    if (!enabled) return;
    void check();
    const timer = setInterval(check, EVERY_MS);
    document.addEventListener("visibilitychange", check);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", check); };
  }, [enabled, check, pathname]);

  const dismiss = () => { if (popup) markSeen(popup.id); setPopup(null); };
  return { live, popup, dismiss };
}

export function NoticePopup({ notice, onLater }: { notice: Notice; onLater: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, [notice.id]);
  return (
    <dialog ref={ref} onCancel={(e) => { e.preventDefault(); onLater(); }} aria-labelledby="notice-title"
      className="mx-auto mb-0 mt-auto w-full max-w-md rounded-t-3xl border-t-4 border-mint bg-white p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] text-center text-ink shadow-2xl backdrop:bg-ocean-950/60 sm:my-auto sm:rounded-3xl sm:border-4">
      <span className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-mint/25 text-ocean"><BellRing aria-hidden className="h-7 w-7" /></span>
      <h2 id="notice-title" className="mt-3 text-lg font-extrabold text-ocean">{notice.title}</h2>
      {notice.body && <p className="mt-1 text-sm text-ink/75">{notice.body}</p>}
      <div className="mt-5 grid gap-2">
        <Link href={notice.href} onClick={onLater} className="grid min-h-12 place-items-center rounded-xl bg-ocean px-4 font-bold text-white">Review now</Link>
        <button type="button" onClick={onLater} className="min-h-12 rounded-xl border-2 border-ocean/20 px-4 font-bold text-ocean">Later</button>
      </div>
    </dialog>
  );
}
