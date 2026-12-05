"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { syncBatch } from "@/app/(app)/finance/actions";
import { METHODS, SYNC_LABEL, kesMinor, toMinor, type DeviceBatch, type DeviceLine, type SyncResult } from "@/lib/collections/catalog";
import { btnGhost, btnPrimary, inputCls, labelCls } from "@/components/ui";

type Unit = { id: string; name: string; kind: string; parent: string | null; entity: string | null };
type Cat = { id: string; name: string; fund_code: string | null };
export type ServerDraft = { id: string; client_ref: string; number: string | null; status: string; org_unit_id: string; collection_date: string; service: string;
  counted_by: string | null; notes: string | null; returned_note: string | null; total_minor: string; lines: DeviceLine[] };

type Sync = "local" | "syncing" | "synced" | "duplicate" | "conflict" | "error" | "submitted";
type Entry = { batch: DeviceBatch; sync: Sync; serverId?: string; number?: string | null; serverStatus?: string; message?: string; updatedAt: string };

const blankLine = (): DeviceLine => ({ categoryId: "", method: "cash", amount: "", reference: "" });
const newBatch = (unitId: string, today: string): DeviceBatch => ({
  clientRef: crypto.randomUUID(), orgUnitId: unitId, collectionDate: today, service: "", countedBy: "", notes: "",
  lines: [blankLine()], savedAt: new Date().toISOString(), capturedOffline: false,
});
const sum = (lines: DeviceLine[]) => lines.reduce((a, l) => a + (toMinor(l.amount) ?? 0n), 0n);

/**
 * Offline-first collection capture for outstations. Every batch is saved on
 * this device first (with its own reference), then sent to the server when
 * there is a connection. Sending the same batch twice is harmless. Nothing is
 * overwritten silently: a batch the parish has already moved on is reported
 * as a conflict. Submitting needs a connection; verification and posting
 * happen at the parish.
 */
export function CollectionCapture({ userId, units, categories, today, serverDrafts }: {
  userId: string; units: Unit[]; categories: Cat[]; today: string; serverDrafts: ServerDraft[];
}) {
  const router = useRouter();
  const key = `churchos.collections.v1.${userId}`;
  const [entries, setEntries] = useState<Entry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [online, setOnline] = useState(true);
  const [draft, setDraft] = useState<DeviceBatch>(() => newBatch(units[0]?.id ?? "", today));
  const [flash, setFlash] = useState<{ tone: "ok" | "warn" | "err"; text: string } | null>(null);
  const busy = useRef(false);

  // Load what is on the device; keep it in step with storage.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(key);
      const list: Entry[] = raw ? JSON.parse(raw) : [];
      const weekAgo = Date.now() - 7 * 86400_000;
      setEntries(list.filter((e) => e.sync !== "submitted" || Date.parse(e.updatedAt) > weekAgo));
    } catch { setEntries([]); }
    setOnline(navigator.onLine);
    setLoaded(true);
  }, [key]);
  useEffect(() => { if (loaded) localStorage.setItem(key, JSON.stringify(entries)); }, [entries, loaded, key]);

  const upsert = useCallback((e: Entry) => setEntries((list) => [e, ...list.filter((x) => x.batch.clientRef !== e.batch.clientRef)]), []);

  const apply = useCallback((entry: Entry, r: SyncResult): Entry => {
    const now = new Date().toISOString();
    if (r.status === "synced") return { ...entry, sync: "synced", serverId: r.serverId, number: r.number, serverStatus: r.serverStatus, message: r.message, updatedAt: now };
    if (r.status === "submitted") return { ...entry, sync: "submitted", serverId: r.serverId, number: r.number, serverStatus: "submitted", message: r.message, updatedAt: now };
    if (r.status === "duplicate") return { ...entry, sync: "duplicate", message: `${r.message} (${r.existing.number ?? "draft"}, ${r.existing.status}, KES ${kesMinor(r.existing.total)})`, updatedAt: now };
    if (r.status === "conflict") return { ...entry, sync: "conflict", serverId: r.serverId, number: r.number, serverStatus: r.serverStatus, message: r.message, updatedAt: now };
    return { ...entry, sync: "error", message: r.message, updatedAt: now };
  }, []);

  const send = useCallback(async (entry: Entry, opts: { submit?: boolean; allowDuplicate?: boolean } = {}) => {
    upsert({ ...entry, sync: "syncing" });
    let r: SyncResult;
    try { r = await syncBatch(entry.batch, opts); } catch { r = { status: "error", message: "No connection. It stays on this device and will be sent later." }; }
    const next = apply(entry, r);
    upsert(next);
    if (r.status === "synced" || r.status === "submitted") router.refresh();
    return next;
  }, [apply, upsert, router]);

  // Send everything waiting whenever a connection is available.
  const flush = useCallback(async () => {
    if (busy.current || !navigator.onLine) return;
    busy.current = true;
    try {
      const pending = JSON.parse(localStorage.getItem(key) ?? "[]") as Entry[];
      for (const e of pending.filter((x) => x.sync === "local" || x.sync === "error")) await send(e);
    } finally { busy.current = false; }
  }, [key, send]);
  useEffect(() => {
    const on = () => { setOnline(true); void flush(); };
    const off = () => setOnline(false);
    window.addEventListener("online", on); window.addEventListener("offline", off);
    const t = setInterval(() => { if (navigator.onLine) void flush(); }, 60_000);
    if (loaded) void flush();
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); clearInterval(t); };
  }, [flush, loaded]);

  const unit = units.find((u) => u.id === draft.orgUnitId);
  const total = sum(draft.lines);
  const badLine = draft.lines.findIndex((l) => (l.amount.trim() && toMinor(l.amount) === null));
  const editing = entries.find((e) => e.batch.clientRef === draft.clientRef);
  const setLine = (i: number, patch: Partial<DeviceLine>) => setDraft((d) => ({ ...d, lines: d.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) }));

  const validate = (forSubmit: boolean) => {
    if (!draft.orgUnitId) return "Choose where it was collected.";
    if (!draft.collectionDate || draft.collectionDate > today) return "Enter the collection date (not in the future).";
    if (draft.service.trim().length < 2) return "Say which Mass or service (e.g. Sunday 2nd Mass).";
    if (badLine >= 0) return `Line ${badLine + 1}: enter an amount like 1,250 or 1250.50.`;
    const used = draft.lines.filter((l) => l.categoryId || l.amount.trim());
    if (used.some((l) => !l.categoryId)) return "Choose a category on every line with an amount.";
    if (forSubmit && used.length === 0) return "Add at least one line.";
    return null;
  };

  const save = async (submit: boolean) => {
    const err = validate(submit);
    if (err) { setFlash({ tone: "err", text: err }); return; }
    const batch: DeviceBatch = { ...draft, lines: draft.lines.filter((l) => l.categoryId || l.amount.trim()),
      savedAt: new Date().toISOString(), capturedOffline: draft.capturedOffline || !navigator.onLine };
    const entry: Entry = { batch, sync: "local", updatedAt: batch.savedAt, serverId: editing?.serverId, number: editing?.number };
    upsert(entry);
    if (!navigator.onLine) {
      setFlash({ tone: "warn", text: "Saved on this device. It will be sent automatically when there is a connection." });
      setDraft(newBatch(batch.orgUnitId, today));
      return;
    }
    const res = await send(entry, { submit });
    if (res.sync === "synced" || res.sync === "submitted") {
      setFlash({ tone: "ok", text: res.message ?? "Saved." });
      setDraft(newBatch(batch.orgUnitId, today));
    } else {
      setFlash({ tone: res.sync === "duplicate" ? "warn" : "err", text: res.message ?? "Not sent." });
    }
  };

  const open = (b: DeviceBatch) => { setDraft({ ...b, lines: b.lines.length ? b.lines : [blankLine()] }); setFlash(null); window.scrollTo({ top: 0, behavior: "smooth" }); };
  const openServer = (s: ServerDraft) => open({ clientRef: s.client_ref, orgUnitId: s.org_unit_id, collectionDate: s.collection_date, service: s.service,
    countedBy: s.counted_by ?? "", notes: s.notes ?? "", lines: s.lines, savedAt: new Date().toISOString(), capturedOffline: false });

  const onDevice = useMemo(() => new Set(entries.map((e) => e.batch.clientRef)), [entries]);
  const serverOnly = serverDrafts.filter((s) => !onDevice.has(s.client_ref) || entries.find((e) => e.batch.clientRef === s.client_ref)?.sync === "submitted");
  const waiting = entries.filter((e) => ["local", "error", "syncing"].includes(e.sync)).length;

  if (units.length === 0) {
    return <p className="rounded-2xl border border-ice-200 bg-white p-5 text-sm text-ink/70">You are not assigned to record collections for any parish or outstation.</p>;
  }

  return (
    <div className="space-y-5">
      <div role="status" className={`flex flex-wrap items-center gap-3 rounded-2xl border-2 px-4 py-3 text-sm font-semibold ${online ? "border-mint bg-mint/10 text-ocean-900" : "border-amber-300 bg-amber-50 text-amber-900"}`}>
        <span className={`h-2.5 w-2.5 rounded-full ${online ? "bg-mint" : "bg-amber-500"}`} />
        {online ? "Online: batches are sent to the parish as you save them." : "Offline: batches are saved on this device and sent when the connection returns."}
        {waiting > 0 && <span className="ml-auto">{waiting} waiting to send</span>}
      </div>

      <section className="rounded-2xl border border-ice-200 bg-white p-5 shadow-sm">
        <h2 className="mb-4 text-base font-black text-ocean">{editing || serverDrafts.some((s) => s.client_ref === draft.clientRef) ? "Edit batch" : "New collection batch"}</h2>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <div>
            <label className={labelCls} htmlFor="cb-unit">Collected at</label>
            <select id="cb-unit" value={draft.orgUnitId} onChange={(e) => setDraft({ ...draft, orgUnitId: e.target.value })} className={inputCls}>
              {units.map((u) => <option key={u.id} value={u.id}>{u.name}{u.kind === "outstation" && u.parent ? ` (${u.parent})` : ""}</option>)}
            </select>
            {unit?.entity && <p className="mt-1 text-xs text-ink/60">Books: {unit.entity}</p>}
          </div>
          <div>
            <label className={labelCls} htmlFor="cb-date">Date</label>
            <input id="cb-date" type="date" max={today} value={draft.collectionDate} onChange={(e) => setDraft({ ...draft, collectionDate: e.target.value })} className={inputCls} />
          </div>
          <div>
            <label className={labelCls} htmlFor="cb-service">Mass / service</label>
            <input id="cb-service" value={draft.service} maxLength={80} placeholder="e.g. Sunday 2nd Mass" onChange={(e) => setDraft({ ...draft, service: e.target.value })} className={inputCls} />
          </div>
          <div>
            <label className={labelCls} htmlFor="cb-counted">Counted by</label>
            <input id="cb-counted" value={draft.countedBy} maxLength={160} placeholder="Two counters' names" onChange={(e) => setDraft({ ...draft, countedBy: e.target.value })} className={inputCls} />
          </div>
        </div>

        <div className="mt-4 space-y-2">
          {draft.lines.map((l, i) => {
            const cat = categories.find((c) => c.id === l.categoryId);
            return (
              <div key={i} className="grid items-end gap-2 rounded-xl border border-ice-200 bg-ice/30 p-3 sm:grid-cols-[2fr_1fr_1fr_1.2fr_auto]">
                <div>
                  <label className={labelCls} htmlFor={`cl-cat-${i}`}>Category</label>
                  <select id={`cl-cat-${i}`} value={l.categoryId} onChange={(e) => setLine(i, { categoryId: e.target.value })} className={inputCls}>
                    <option value="">Choose...</option>
                    {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                  {cat?.fund_code && <p className="mt-1 text-xs text-ink/60">Goes to the {cat.fund_code} fund only</p>}
                </div>
                <div>
                  <label className={labelCls} htmlFor={`cl-method-${i}`}>Received as</label>
                  <select id={`cl-method-${i}`} value={l.method} onChange={(e) => setLine(i, { method: e.target.value })} className={inputCls}>
                    {Object.entries(METHODS).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                  </select>
                </div>
                <div>
                  <label className={labelCls} htmlFor={`cl-amt-${i}`}>Amount (KES)</label>
                  <input id={`cl-amt-${i}`} inputMode="decimal" value={l.amount} onChange={(e) => setLine(i, { amount: e.target.value })}
                    className={`${inputCls} text-right tabular-nums ${l.amount.trim() && toMinor(l.amount) === null ? "border-red-400" : ""}`} />
                </div>
                <div>
                  <label className={labelCls} htmlFor={`cl-ref-${i}`}>Reference</label>
                  <input id={`cl-ref-${i}`} value={l.reference} maxLength={80} placeholder={l.method === "mpesa" ? "M-Pesa code" : l.method === "cheque" ? "Cheque no." : "Optional"}
                    onChange={(e) => setLine(i, { reference: e.target.value })} className={inputCls} />
                </div>
                <button type="button" aria-label={`Remove line ${i + 1}`} disabled={draft.lines.length === 1}
                  onClick={() => setDraft({ ...draft, lines: draft.lines.filter((_, j) => j !== i) })}
                  className="mb-1 rounded px-2 py-1 text-lg leading-none text-ink/40 hover:bg-red-50 hover:text-red-700 disabled:opacity-30">×</button>
              </div>
            );
          })}
          <div className="flex flex-wrap items-center justify-between gap-3">
            {draft.lines.length < 40 && <button type="button" onClick={() => setDraft({ ...draft, lines: [...draft.lines, blankLine()] })} className={`${btnGhost} px-3 py-1.5 text-xs`}>+ Add line</button>}
            <p className="text-lg font-black tabular-nums text-ocean">Total KES {kesMinor(total)}</p>
          </div>
        </div>
        <div className="mt-3">
          <label className={labelCls} htmlFor="cb-notes">Notes</label>
          <input id="cb-notes" value={draft.notes} maxLength={500} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} className={inputCls} placeholder="Optional" />
        </div>

        {flash && (
          <p role={flash.tone === "err" ? "alert" : "status"} className={`mt-4 rounded-lg px-3 py-2 text-sm font-semibold ${
            flash.tone === "ok" ? "bg-mint/20 text-ocean-900" : flash.tone === "warn" ? "bg-amber-50 text-amber-900" : "bg-red-50 text-red-800"}`}>{flash.text}</p>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => void save(false)} className={btnPrimary}>Save{online ? "" : " on this device"}</button>
          <button type="button" onClick={() => void save(true)} disabled={!online}
            className="inline-flex items-center justify-center rounded-lg bg-mint px-4 py-2 text-sm font-bold text-ocean-950 hover:bg-mint-600 disabled:opacity-40"
            title={online ? "Send to the parish for verification" : "Submitting needs a connection"}>
            {online ? "Save and submit to the parish" : "Connect to submit"}
          </button>
          <button type="button" onClick={() => { setDraft(newBatch(draft.orgUnitId, today)); setFlash(null); }} className={btnGhost}>Clear</button>
        </div>
      </section>

      <section className="rounded-2xl border border-ice-200 bg-white p-5 shadow-sm">
        <h2 className="mb-3 text-base font-black text-ocean">On this device</h2>
        {entries.length === 0 ? <p className="text-sm text-ink/60">Nothing saved on this device.</p> : (
          <ul className="divide-y divide-ice-200">
            {entries.map((e) => {
              const u = units.find((x) => x.id === e.batch.orgUnitId);
              const label = e.sync === "submitted" ? `Submitted${e.number ? ` as ${e.number}` : ""}` : SYNC_LABEL[e.sync];
              const tone = e.sync === "submitted" || e.sync === "synced" ? "text-ocean-900 bg-mint/20" : e.sync === "error" || e.sync === "conflict" ? "text-red-800 bg-red-50" : "text-amber-900 bg-amber-50";
              return (
                <li key={e.batch.clientRef} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                  <div className="min-w-48 flex-1">
                    <div className="font-bold text-ocean">{u?.name ?? "Unknown unit"} · {e.batch.service || "No service"} · {e.batch.collectionDate}</div>
                    <div className="text-xs text-ink/60">KES {kesMinor(sum(e.batch.lines))} · {e.batch.lines.length} line(s){e.batch.capturedOffline ? " · captured offline" : ""}</div>
                    {e.message && e.sync !== "synced" && <div className="mt-0.5 text-xs text-ink/70">{e.message}</div>}
                  </div>
                  <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${tone}`}>{label}</span>
                  <div className="flex gap-1.5">
                    {["local", "synced", "error", "duplicate"].includes(e.sync) && <button type="button" onClick={() => open(e.batch)} className={`${btnGhost} px-2.5 py-1 text-xs`}>Edit</button>}
                    {(e.sync === "local" || e.sync === "error") && online && <button type="button" onClick={() => void send(e)} className={`${btnGhost} px-2.5 py-1 text-xs`}>Send now</button>}
                    {e.sync === "duplicate" && online && (
                      <button type="button" onClick={() => void send(e, { allowDuplicate: true })} className={`${btnGhost} px-2.5 py-1 text-xs`}>It is a different batch: send</button>
                    )}
                    {["submitted", "conflict", "synced"].includes(e.sync) && (
                      <button type="button" onClick={() => setEntries((l) => l.filter((x) => x.batch.clientRef !== e.batch.clientRef))} className={`${btnGhost} px-2.5 py-1 text-xs`}
                        title={e.sync === "synced" ? "The draft stays on the server" : undefined}>Remove from device</button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {serverOnly.length > 0 && (
        <section className="rounded-2xl border border-ice-200 bg-white p-5 shadow-sm">
          <h2 className="mb-3 text-base font-black text-ocean">Drafts and returned batches on the server</h2>
          <ul className="divide-y divide-ice-200">
            {serverOnly.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                <div className="min-w-48 flex-1">
                  <div className="font-bold text-ocean">{units.find((u) => u.id === s.org_unit_id)?.name} · {s.service} · {s.collection_date}</div>
                  <div className="text-xs text-ink/60">{s.number ?? "Not yet submitted"} · KES {kesMinor(s.total_minor)}</div>
                  {s.status === "returned" && s.returned_note && <div className="mt-0.5 text-xs font-semibold text-amber-800">Returned: {s.returned_note}</div>}
                </div>
                <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-bold text-amber-900">{s.status === "returned" ? "Returned for correction" : "Draft"}</span>
                <button type="button" onClick={() => openServer(s)} className={`${btnGhost} px-2.5 py-1 text-xs`}>Open</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
