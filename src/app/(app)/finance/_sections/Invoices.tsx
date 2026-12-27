import Link from "next/link";
import { BUCKETS, ageByParty } from "@/lib/finance/calc";
import { PAY_METHODS, PAY_STATUS, SIDES, controlCheck, invoiceState, listInvoices, listPayments, type InvoiceRow, type PaymentRow, type Side } from "@/lib/finance/invoices";
import { kes } from "@/lib/fleet/catalog";
import { Badge, Card, NoAccess, SectionIntro, Stat, Table, Td, btnPrimary, fmtDate } from "@/components/ui";
import { BooksPicker, NoBooks, booksCtx } from "@/app/(app)/accounting/_sections/common";

const plain = (n: bigint) => kes(n).replace("KES ", "");
const FILTERS = { open: "Open", waiting: "Waiting for approval", overdue: "Overdue", paid: "Paid", all: "All" } as const;
type Filter = keyof typeof FILTERS;
export const accountHref = (side: Side, fe: string, party: string) => `/finance/accounts?side=${side}&fe=${fe}&party=${party}`;

export function InvoiceCards({ rows, today }: { rows: InvoiceRow[]; today: string }) {
  return (
    <ul className="grid gap-3 lg:grid-cols-2">
      {rows.map((r) => {
        const st = invoiceState(r, today);
        return (
          <li key={r.id}>
            <Link href={`${SIDES[r.side].base}/${r.id}`} className="block h-full rounded-2xl border border-ice-200 bg-white p-4 shadow-sm hover:border-ocean/40">
              <span className="flex items-start justify-between gap-3">
                <span className="min-w-0"><span className="block truncate font-extrabold text-ocean">{r.party_name}</span><span className="block truncate text-sm text-ink/75">{r.description}</span></span>
                <Badge tone={st.tone}>{st.label}</Badge>
              </span>
              <span className="mt-3 flex items-end justify-between gap-3">
                <span className="text-xs text-ink/65">{r.number}<br />Due {fmtDate(r.due_date)}</span>
                <span className="text-right">
                  <span className="block font-black tabular-nums text-ocean">{kes(r.status === "approved" && r.balance > 0n ? r.balance : r.total)}</span>
                  {r.status === "approved" && r.balance > 0n && r.paid > 0n && <span className="block text-xs text-ink/65">left of {kes(r.total)}</span>}
                </span>
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export async function InvoicesSection({ side, fe, show }: { side: Side; fe?: string; show?: string }) {
  const s = SIDES[side], { ctx, run, entities, entity, may, today } = await booksCtx(fe, s.view);
  if (!entity) return entities.length ? <NoAccess /> : <NoBooks />;
  const all = await run((tx) => listInvoices(tx, ctx.principal, { side, entityId: entity.id }));
  const open = all.filter((r) => r.balance > 0n), late = open.filter((r) => r.due_date < today), waiting = all.filter((r) => r.status === "submitted");
  const f: Filter = show && show in FILTERS ? (show as Filter) : "open";
  const rows = f === "open" ? [...waiting, ...open] : f === "waiting" ? waiting : f === "overdue" ? late : f === "paid" ? all.filter((r) => r.status === "approved" && r.balance === 0n) : all;
  const sum = (l: InvoiceRow[]) => l.reduce((a, r) => a + r.balance, 0n);
  return (
    <div className="space-y-5">
      <BooksPicker entities={entities} current={entity} base={s.base} tab="list" />
      <SectionIntro text={side === "receivable" ? "Invoices to parishes, tenants and others. Once approved, an invoice enters the books and stays owing until it is paid."
        : "What suppliers have charged. One person enters a bill, a second approves it, and a third approves the payment."}
        actions={may(s.create) ? <Link href={`${s.base}/new?fe=${entity.id}`} className={btnPrimary}>{side === "receivable" ? "New invoice" : "Enter a bill"}</Link> : undefined} />
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-3">
        <Stat label={side === "receivable" ? "Owed to us" : "We owe"} value={plain(sum(open))} hint={`KES, ${open.length} open`} />
        <Stat label="Overdue" value={plain(sum(late))} hint={`KES, ${late.length} ${s.doc}${late.length === 1 ? "" : "s"}`} />
        <Stat label="Waiting for approval" value={waiting.length} />
      </div>
      <nav aria-label="Show" className="flex flex-wrap gap-1.5">
        {(Object.keys(FILTERS) as Filter[]).map((k) => (
          <Link key={k} href={`${s.base}?tab=list&fe=${entity.id}&show=${k}`} aria-current={f === k ? "true" : undefined}
            className={`flex min-h-11 items-center rounded-full border-2 px-3.5 text-xs font-bold sm:min-h-8 ${f === k ? "border-ocean bg-ocean text-white" : "border-ocean/20 bg-white text-ocean hover:border-ocean/40"}`}>{FILTERS[k]}</Link>
        ))}
      </nav>
      {rows.length ? <InvoiceCards rows={rows} today={today} /> : <Card><p className="text-sm text-ink/70">Nothing to show here.</p></Card>}
    </div>
  );
}

/** Who owes what, by how late it is, checked against the ledger. */
export async function AgeingSection({ side, fe }: { side: Side; fe?: string }) {
  const s = SIDES[side], { ctx, run, entities, entity, today } = await booksCtx(fe, s.view);
  if (!entity) return entities.length ? <NoAccess /> : <NoBooks />;
  const { rows, check } = await run(async (tx) => ({
    rows: await listInvoices(tx, ctx.principal, { side, entityId: entity.id, status: "approved" }), check: await controlCheck(tx, entity.id, side) }));
  const aged = ageByParty(rows, today), total = aged.reduce((a, p) => a + p.total, 0n);
  const buckets = BUCKETS.map((b) => ({ ...b, amount: aged.reduce((a, p) => a + p.buckets[b.key], 0n) }));
  return (
    <div className="space-y-5">
      <BooksPicker entities={entities} current={entity} base={s.base} tab="ageing" />
      <Card title={side === "receivable" ? "Owed to us, by how late" : "Owed by us, by how late"}>
        <p className="text-3xl font-black tabular-nums text-ocean">{kes(total)}</p>
        <p className="text-sm text-ink/70">On {fmtDate(today)}</p>
        <ul className="mt-4 space-y-2.5">
          {buckets.map((b) => {
            const pct = total ? Number((b.amount * 1000n) / total) / 10 : 0;
            return (
              <li key={b.key} className="grid grid-cols-[6.5rem_1fr_auto] items-center gap-3 text-sm">
                <span className="font-semibold">{b.label}</span>
                <span aria-hidden className="h-3"><span className="block h-full rounded-r bg-ocean" style={{ width: `${pct}%` }} /></span>
                <span className="text-right font-bold tabular-nums">{plain(b.amount)}</span>
              </li>
            );
          })}
        </ul>
      </Card>
      {check.mapped && (check.difference === 0n
        ? <p className="rounded-xl bg-mint/20 px-4 py-3 text-sm font-semibold text-ocean-900">This agrees with the ledger.</p>
        : <p role="alert" className="rounded-xl bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900">The ledger shows {kes(check.ledger)}, a difference of {kes(check.difference < 0n ? -check.difference : check.difference)}. Something was entered straight into that account, such as an opening balance or a manual journal.</p>)}
      <ul className="space-y-3 md:hidden">
        {aged.map((p) => (
          <li key={p.party_id}>
            <Link href={accountHref(side, entity.id, p.party_id)} className="block rounded-2xl border border-ice-200 bg-white p-4 shadow-sm">
              <span className="flex justify-between gap-3 font-extrabold text-ocean"><span className="min-w-0 truncate">{p.party_name}</span><span className="tabular-nums">{plain(p.total)}</span></span>
              <span className="mt-2 block space-y-1 text-sm">{BUCKETS.filter((b) => p.buckets[b.key] > 0n).map((b) => <span key={b.key} className="flex justify-between"><span className="text-ink/70">{b.label}</span><span className="tabular-nums">{plain(p.buckets[b.key])}</span></span>)}</span>
            </Link>
          </li>
        ))}
      </ul>
      <div className="hidden md:block">
        <Table head={[s.Party, ...BUCKETS.map((b) => b.label), "Total (KES)"]} empty="Nothing is owing.">
          {aged.map((p) => (
            <tr key={p.party_id}>
              <Td><Link href={accountHref(side, entity.id, p.party_id)} className="font-bold text-ocean hover:underline">{p.party_name}</Link></Td>
              {BUCKETS.map((b) => <Td key={b.key} className="text-right tabular-nums">{p.buckets[b.key] ? plain(p.buckets[b.key]) : "-"}</Td>)}
              <Td className="text-right font-black tabular-nums">{plain(p.total)}</Td>
            </tr>
          ))}
        </Table>
      </div>
    </div>
  );
}

export function PaymentCards({ rows }: { rows: PaymentRow[] }) {
  return (
    <ul className="grid gap-3 lg:grid-cols-2">
      {rows.map((y) => (
        <li key={y.id}>
          <Link href={`/finance/payments/${y.id}`} className="block h-full rounded-2xl border border-ice-200 bg-white p-4 shadow-sm hover:border-ocean/40">
            <span className="flex items-start justify-between gap-3">
              <span className="min-w-0"><span className="block truncate font-extrabold text-ocean">{y.party_name}</span><span className="block text-xs text-ink/65">{y.number}, for {y.invoices.map((i) => i.number).join(", ")}</span></span>
              <Badge tone={PAY_STATUS[y.status].tone}>{y.kind === "write_off" && y.status === "paid" ? "Written off" : y.side === "receivable" && y.status === "paid" ? "Received" : PAY_STATUS[y.status].label}</Badge>
            </span>
            <span className="mt-3 flex items-end justify-between gap-3">
              <span className="text-xs text-ink/65">{y.paid_on ? fmtDate(y.paid_on) : `Asked ${fmtDate(y.created_at)}`}{y.method ? `, ${PAY_METHODS[y.method]}` : ""}{y.reference && <><br />{y.reference}</>}</span>
              <span className="font-black tabular-nums text-ocean">{kes(y.amount_minor)}</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export async function PaymentsSection({ side, fe }: { side: Side; fe?: string }) {
  const s = SIDES[side], { ctx, run, entities, entity } = await booksCtx(fe, s.view);
  if (!entity) return entities.length ? <NoAccess /> : <NoBooks />;
  const rows = await run((tx) => listPayments(tx, ctx.principal, { side, entityId: entity.id }));
  return (
    <div className="space-y-5">
      <BooksPicker entities={entities} current={entity} base={s.base} tab="payments" />
      <SectionIntro text={side === "receivable" ? "Money received against invoices, and debts written off. To record money, open the invoice." : "Payments to suppliers. Church OS records them; the money itself is sent from the bank or M-Pesa."} />
      {rows.length ? <PaymentCards rows={rows} /> : <Card><p className="text-sm text-ink/70">No payments yet.</p></Card>}
    </div>
  );
}
