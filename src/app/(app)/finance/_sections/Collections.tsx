import Link from "next/link";
import { requireContext } from "@/lib/auth/session";
import { withTenant, type Tx } from "@/lib/db";
import { can, scopeFor } from "@/lib/rbac/authz";
import { todayIn } from "@/lib/fleet/queries";
import { batchLines, captureUnits, listBatches, listCategories, type BatchRow } from "@/lib/collections/queries";
import { BATCH_STATUS, CATEGORY_KINDS, METHODS, kesMinor } from "@/lib/collections/catalog";
import { CollectionCapture, type ServerDraft } from "@/components/collections/CollectionCapture";
import { RegisterServiceWorker } from "@/components/collections/RegisterServiceWorker";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, SectionIntro, Stat, Table, Td, btnPrimary, fmtDate, inputCls, labelCls } from "@/components/ui";
import { Select, opts } from "@/app/(app)/fleet/_sections/fields";
import { createCategory } from "../actions";

const BASE = "/finance/collections";
const ctxTx = async () => {
  const ctx = await requireContext();
  const run = <T,>(fn: (tx: Tx) => Promise<T>) => withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, fn);
  return { ctx, run, today: todayIn(ctx.tenant.timezone) };
};
const hasAny = (scope: "all" | Set<string>) => scope === "all" || scope.size > 0;

export const BatchLink = ({ b }: { b: Pick<BatchRow, "id" | "number"> }) => (
  <Link href={`${BASE}/${b.id}`} className="font-black text-ocean underline-offset-2 hover:underline">{b.number ?? "Draft"}</Link>
);
const StatusBadge = ({ s }: { s: string }) => <Badge tone={BATCH_STATUS[s].tone}>{BATCH_STATUS[s].label}</Badge>;

function BatchTable({ rows, empty, showEntity = false }: { rows: BatchRow[]; empty: string; showEntity?: boolean }) {
  return (
    <Table head={["Batch", "Collected at", "Date", "Service", ...(showEntity ? ["Books"] : []), "Amount (KES)", "Captured by", "Status"]} empty={empty}>
      {rows.map((b) => (
        <tr key={b.id}>
          <Td><BatchLink b={b} />{b.captured_offline && <div className="text-xs text-ink/50">captured offline</div>}</Td>
          <Td>{b.unit}</Td>
          <Td className="whitespace-nowrap">{fmtDate(b.collection_date)}</Td>
          <Td>{b.service}</Td>
          {showEntity && <Td className="text-xs">{b.entity}</Td>}
          <Td className="text-right tabular-nums">{kesMinor(b.total_minor)}</Td>
          <Td className="text-xs">{b.created_by_name}</Td>
          <Td><StatusBadge s={b.status} />{b.journal_number && <div className="text-xs text-ink/50">{b.journal_number}</div>}</Td>
        </tr>
      ))}
    </Table>
  );
}

// ---------------------------------------------------------------------------
export async function CaptureSection() {
  const { ctx, run, today } = await ctxTx();
  if (!can(ctx.principal, "finance.collection.view") && !hasAny(scopeFor(ctx.principal, "finance.collection.create"))) return <NoAccess />;
  if (!hasAny(scopeFor(ctx.principal, "finance.collection.create"))) {
    return <Card><p className="text-sm text-ink/70">Collections are captured by outstation collection officers and the parish office. You can follow them under Verification and Consolidation.</p></Card>;
  }
  const data = await run(async (tx) => {
    const units = await captureUnits(tx, ctx.principal, today);
    const categories = await listCategories(tx);
    const mine = await listBatches(tx, ctx.principal, "finance.collection.create", { mine: ctx.user.id, limit: 30 });
    const editable = mine.filter((b) => ["draft", "returned"].includes(b.status));
    const drafts: ServerDraft[] = [];
    for (const b of editable) {
      const lines = await batchLines(tx, b.id);
      drafts.push({ id: b.id, client_ref: b.client_ref, number: b.number, status: b.status, org_unit_id: b.org_unit_id, collection_date: b.collection_date,
        service: b.service, counted_by: b.counted_by, notes: b.notes, returned_note: b.returned_note, total_minor: b.total_minor,
        lines: lines.map((l) => ({ categoryId: l.category_id, method: l.method, amount: (Number(BigInt(l.amount_minor)) / 100).toFixed(2).replace(/\.00$/, ""), reference: l.reference ?? "" })) });
    }
    return { units, categories, mine, drafts };
  });
  return (
    <div className="space-y-5">
      <RegisterServiceWorker />
      <SectionIntro text="Record each Mass or service as one batch: what was collected, by category and by how it was received. Batches are kept on this device and sent to the parish as soon as there is a connection. The parish then checks them against the deposit and posts them." />
      <CollectionCapture userId={ctx.user.id} today={today} serverDrafts={data.drafts}
        units={data.units.map((u) => ({ id: u.id, name: u.name, kind: u.kind, parent: u.parent, entity: u.entity }))}
        categories={data.categories.map((c) => ({ id: c.id, name: c.name, fund_code: c.fund_code }))} />
      <Card title="My recent batches">
        <BatchTable rows={data.mine.filter((b) => !["draft"].includes(b.status))} empty="Nothing submitted yet." />
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function VerificationSection({ status }: { status?: string }) {
  const { ctx, run } = await ctxTx();
  const verifyScope = scopeFor(ctx.principal, "finance.collection.verify");
  const postScope = scopeFor(ctx.principal, "finance.collection.post");
  if (!can(ctx.principal, "finance.collection.view")) return <NoAccess />;
  const canWork = hasAny(verifyScope) || hasAny(postScope);
  const perm = canWork ? (hasAny(verifyScope) ? "finance.collection.verify" : "finance.collection.post") : "finance.collection.view";
  const filter = ["submitted", "verified", "returned", "posted"].includes(status ?? "") ? status! : undefined;
  const rows = await run((tx) => listBatches(tx, ctx.principal, perm, { status: filter ? [filter] : ["submitted", "verified", "returned"], limit: 300 }));
  const counts = (s: string) => rows.filter((r) => r.status === s);
  const sumOf = (rs: BatchRow[]) => kesMinor(rs.reduce((a, r) => a + BigInt(r.total_minor), 0n));
  return (
    <div className="space-y-5">
      <SectionIntro text={canWork
        ? "Check each submitted batch against the bank deposit slip, M-Pesa statement or cash receipt, then verify it, or return it with a note. Verified batches are posted to the parish books. Whoever captured or submitted a batch cannot verify it."
        : "You can see collections in your scope. Verifying and posting are done by the parish."} />
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label="To verify" value={counts("submitted").length} hint={`KES ${sumOf(counts("submitted"))}`} />
        <Stat label="Verified, to post" value={counts("verified").length} hint={`KES ${sumOf(counts("verified"))}`} />
        <Stat label="Returned to outstations" value={counts("returned").length} hint="Waiting for correction" />
      </div>
      <nav aria-label="Filter batches" className="flex flex-wrap gap-1.5">
        {[undefined, "submitted", "verified", "returned", "posted"].map((s) => (
          <Link key={s ?? "open"} href={`${BASE}?tab=verification${s ? `&status=${s}` : ""}`} aria-current={filter === s ? "true" : undefined}
            className={`rounded-full border-2 px-3 py-1 text-xs font-bold ${filter === s ? "border-ocean bg-ocean text-white" : "border-ocean/20 bg-white text-ocean hover:border-ocean/40"}`}>
            {s ? BATCH_STATUS[s].label : "Open work"}
          </Link>
        ))}
      </nav>
      <Card><BatchTable rows={rows} empty="Nothing waiting. Submitted batches appear here." showEntity /></Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function ConsolidationSection({ from, to }: { from?: string; to?: string }) {
  const { ctx, run, today } = await ctxTx();
  if (!can(ctx.principal, "finance.collection.view")) return <NoAccess />;
  const isDate = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const end = isDate(to) ? to! : today;
  const start = isDate(from) ? from! : `${end.slice(0, 7)}-01`;
  const scope = scopeFor(ctx.principal, "finance.collection.view");
  const ids = scope === "all" ? null : [...scope];
  const data = await run(async (tx) => {
    const byUnit = await tx<{ entity: string; unit: string; kind: string; status: string; n: number; total: string }[]>`
      SELECT fe.name AS entity, u.name AS unit, u.kind, b.status, count(*)::int AS n, sum(b.total_minor)::text AS total
        FROM collection_batches b JOIN org_units u ON u.id = b.org_unit_id JOIN financial_entities fe ON fe.id = b.financial_entity_id
       WHERE b.collection_date BETWEEN ${start}::date AND ${end}::date AND b.status NOT IN ('cancelled','draft')
         AND (${ids}::uuid[] IS NULL OR b.org_unit_id = ANY(${ids}::uuid[]))
       GROUP BY fe.name, u.name, u.kind, b.status ORDER BY fe.name, u.kind DESC, u.name`;
    const byCategory = await tx<{ name: string; fund_code: string | null; method: string; total: string }[]>`
      SELECT c.name, c.fund_code, l.method, sum(l.amount_minor)::text AS total
        FROM collection_lines l JOIN collection_batches b ON b.id = l.batch_id JOIN collection_categories c ON c.id = l.category_id
       WHERE b.collection_date BETWEEN ${start}::date AND ${end}::date AND b.status IN ('verified','posted')
         AND (${ids}::uuid[] IS NULL OR b.org_unit_id = ANY(${ids}::uuid[]))
       GROUP BY c.name, c.fund_code, c.sort_order, l.method ORDER BY c.sort_order, c.name, l.method`;
    return { byUnit, byCategory };
  });
  type Row = { entity: string; unit: string; kind: string; s: Record<string, bigint> };
  const rows = new Map<string, Row>();
  for (const r of data.byUnit) {
    const k = `${r.entity}|${r.unit}`;
    const row = rows.get(k) ?? { entity: r.entity, unit: r.unit, kind: r.kind, s: {} };
    row.s[r.status] = (row.s[r.status] ?? 0n) + BigInt(r.total);
    rows.set(k, row);
  }
  const cols = ["submitted", "returned", "verified", "posted"];
  const tot = (s: string) => [...rows.values()].reduce((a, r) => a + (r.s[s] ?? 0n), 0n);
  const cats = new Map<string, { fund: string | null; m: Record<string, bigint> }>();
  for (const c of data.byCategory) {
    const e = cats.get(c.name) ?? { fund: c.fund_code, m: {} };
    e.m[c.method] = (e.m[c.method] ?? 0n) + BigInt(c.total);
    cats.set(c.name, e);
  }
  return (
    <div className="space-y-5">
      <Card>
        <form method="get" className="flex flex-wrap items-end gap-4">
          <input type="hidden" name="tab" value="consolidation" />
          <div><label className={labelCls} htmlFor="cn-from">From</label><input id="cn-from" name="from" type="date" defaultValue={start} className={inputCls} /></div>
          <div><label className={labelCls} htmlFor="cn-to">To</label><input id="cn-to" name="to" type="date" defaultValue={end} className={inputCls} /></div>
          <button type="submit" className={btnPrimary}>Show</button>
        </form>
      </Card>
      <Card title={`By parish and outstation · ${fmtDate(start)} to ${fmtDate(end)}`}>
        <Table head={["Books", "Collected at", "Submitted", "Returned", "Verified", "Posted", "Total (KES)"]} empty="No collections in this period.">
          {[...rows.values()].map((r) => (
            <tr key={`${r.entity}${r.unit}`}>
              <Td className="text-xs">{r.entity}</Td>
              <Td>{r.unit}{r.kind === "outstation" && <span className="ml-1 text-xs text-ink/50">outstation</span>}</Td>
              {cols.map((c) => <Td key={c} className="text-right tabular-nums">{r.s[c] ? kesMinor(r.s[c]) : ""}</Td>)}
              <Td className="text-right font-bold tabular-nums">{kesMinor(cols.reduce((a, c) => a + (r.s[c] ?? 0n), 0n))}</Td>
            </tr>
          ))}
          {rows.size > 0 && (
            <tr className="bg-ice/60 font-black text-ocean">
              <Td /><Td>Total</Td>
              {cols.map((c) => <Td key={c} className="text-right tabular-nums">{kesMinor(tot(c))}</Td>)}
              <Td className="text-right tabular-nums">{kesMinor(cols.reduce((a, c) => a + tot(c), 0n))}</Td>
            </tr>
          )}
        </Table>
        <p className="mt-2 text-xs text-ink/60">Drafts still on devices or unsubmitted are not included. Only posted amounts are in the books.</p>
      </Card>
      <Card title="Verified and posted, by category">
        <Table head={["Category", "Fund", ...Object.values(METHODS), "Total (KES)"]} empty="Nothing verified in this period.">
          {[...cats].map(([name, c]) => (
            <tr key={name}>
              <Td className="font-semibold">{name}</Td>
              <Td className="text-xs">{c.fund ?? "General"}</Td>
              {Object.keys(METHODS).map((m) => <Td key={m} className="text-right tabular-nums">{c.m[m] ? kesMinor(c.m[m]) : ""}</Td>)}
              <Td className="text-right font-bold tabular-nums">{kesMinor(Object.values(c.m).reduce((a, v) => a + v, 0n))}</Td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function CategoriesSection() {
  const { ctx, run } = await ctxTx();
  if (!can(ctx.principal, "finance.collection.view")) return <NoAccess />;
  const canEdit = can(ctx.principal, "finance.collection.configure");
  const cats = await run((tx) => listCategories(tx, true));
  return (
    <div className="space-y-5">
      <SectionIntro text="The categories every outstation and parish uses, set once for the Diocese. A category tied to a fund (for example a building or charity collection) always goes to that fund in the parish books, so its purpose is kept (Canon 1267 §3). Each parish's accountant decides which account each category posts to." />
      <Card title="Collection categories">
        <Table head={["Code", "Category", "Kind", "Fund", "Status"]}>
          {cats.map((c) => (
            <tr key={c.id}>
              <Td className="font-mono text-xs">{c.code}</Td>
              <Td className="font-semibold">{c.name}{c.description && <div className="text-xs font-normal text-ink/60">{c.description}</div>}</Td>
              <Td>{CATEGORY_KINDS[c.kind]}</Td>
              <Td className="text-xs">{c.fund_code ? `${c.fund_code} (restricted to its purpose)` : "General"}</Td>
              <Td><Badge tone={c.status === "active" ? "mint" : "grey"}>{c.status === "active" ? "In use" : "Archived"}</Badge></Td>
            </tr>
          ))}
        </Table>
      </Card>
      {canEdit && (
        <Card title="Add a category">
          <ActionForm action={createCategory} submitLabel="Add category" className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
            <Field label="Code" name="code" id="cc-code" required placeholder="e.g. EDU" />
            <Field label="Name" name="name" id="cc-name" required placeholder="e.g. Education fund collection" className="xl:col-span-2" />
            <Select label="Kind" name="kind" id="cc-kind" options={opts(CATEGORY_KINDS)} defaultValue="special" />
            <Field label="Fund code (optional)" name="fundCode" id="cc-fund" placeholder="e.g. BLD" hint="Only for collections with a fixed purpose." />
            <Field label="Description" name="description" id="cc-desc" className="md:col-span-2 xl:col-span-5" />
          </ActionForm>
        </Card>
      )}
    </div>
  );
}
