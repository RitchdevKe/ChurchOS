/**
 * What the Overview shows: money, vehicles, priests, what needs attention and what is coming up.
 * Everything counts back from today rather than from the 1st, so nothing empties when a month or year
 * begins. Each part is loaded only when the person holds its permission, inside that permission's scope.
 */
import type { Tx } from "@/lib/db";
import { can, scopeFor, type Principal } from "@/lib/rbac/authz";
import { CLERGY, CLERGY_STATUS, listClergy } from "@/lib/clergy/clergy";
import {
  categoryRecords, collectionRecords, collectionView, confirmed, dashboardBooks, journalView, outstationSubmissions, overviewDates,
} from "@/lib/dashboard-overview";
import { addDays } from "@/lib/finance/calc";
import { SIDES, listInvoices, type InvoiceRow, type Side } from "@/lib/finance/invoices";
import { listDrivers, listTrips } from "@/lib/fleet/ops-queries";
import { loadVehicles } from "@/lib/fleet/queries";

export const HORIZON = 30;
export type Attention = { key: string; area: "vehicle" | "driver" | "money" | "books" | "collection"; urgent: boolean; title: string; detail: string; href: string };
export type Upcoming = { key: string; area: Attention["area"] | "trip" | "priest"; date: string; title: string; detail: string; href: string };
export type Owed = { total: bigint; overdue: bigint; count: number; overdueCount: number };

const names = (xs: string[], max = 3) => xs.slice(0, max).join(", ") + (xs.length > max ? ` and ${xs.length - max} more` : "");
const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;

export function owed(rows: InvoiceRow[], side: Side, today: string): Owed {
  const open = rows.filter((r) => r.side === side && r.balance > 0n), late = open.filter((r) => r.due_date < today);
  const sum = (xs: InvoiceRow[]) => xs.reduce((a, r) => a + r.balance, 0n);
  return { total: sum(open), overdue: sum(late), count: open.length, overdueCount: late.length };
}

async function money(tx: Tx, p: Principal, today: string) {
  const books = dashboardBooks(tx, p, journalView);
  const [[cash], flow, closed] = await Promise.all([
    tx<{ now: string; before: string; books: number }[]>`
      SELECT coalesce(sum(l.debit_minor - l.credit_minor), 0)::text AS now,
             coalesce(sum(l.debit_minor - l.credit_minor) FILTER (WHERE j.journal_date <= ${addDays(today, -HORIZON)}::date), 0)::text AS before,
             count(DISTINCT j.financial_entity_id)::int AS books
        FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN ledger_accounts a ON a.id = l.account_id
       WHERE j.financial_entity_id IN (${books}) AND j.status = 'posted' AND j.journal_date <= ${today}::date
         AND a.account_type = 'asset' AND a.subtype IN ('bank','cash','mobile_money')`,
    tx<{ month: string; income: string; expense: string }[]>`
      SELECT to_char(m, 'YYYY-MM') AS month, coalesce(x.income, 0)::text AS income, coalesce(x.expense, 0)::text AS expense
        FROM generate_series(date_trunc('month', ${today}::date) - interval '5 months', date_trunc('month', ${today}::date), interval '1 month') m
        LEFT JOIN (
          SELECT date_trunc('month', j.journal_date) AS month,
                 sum(l.credit_minor - l.debit_minor) FILTER (WHERE a.account_type = 'income') AS income,
                 sum(l.debit_minor - l.credit_minor) FILTER (WHERE a.account_type = 'expense') AS expense
            FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN ledger_accounts a ON a.id = l.account_id
           WHERE j.financial_entity_id IN (${books}) AND j.status = 'posted' AND j.journal_date <= ${today}::date
             AND j.journal_date >= date_trunc('month', ${today}::date) - interval '5 months' AND a.account_type IN ('income','expense')
           GROUP BY 1) x ON x.month = m ORDER BY m`,
    tx<{ id: string; name: string }[]>`
      SELECT e.id, e.name FROM financial_entities e WHERE e.id IN (${dashboardBooks(tx, p, journalView, false)})
         AND EXISTS (SELECT 1 FROM accounting_periods a WHERE a.financial_entity_id = e.id)
         AND NOT EXISTS (SELECT 1 FROM accounting_periods a WHERE a.financial_entity_id = e.id AND a.status = 'open' AND ${today}::date BETWEEN a.start_date AND a.end_date)
       ORDER BY e.name`,
  ]);
  return { cash: { now: BigInt(cash.now), before: BigInt(cash.before), books: cash.books }, flow: flow.map((f) => ({ month: f.month, income: BigInt(f.income), expense: BigInt(f.expense) })), closed };
}

async function collections(tx: Tx, p: Principal, today: string) {
  const from = addDays(today, 1 - HORIZON), prior = addDays(from, -HORIZON);
  const [[total], categories, submissions, [returned]] = await Promise.all([
    tx<{ now: string; before: string }[]>`
      SELECT coalesce(sum(amount) FILTER (WHERE day >= ${from}::date), 0)::text AS now, coalesce(sum(amount) FILTER (WHERE day < ${from}::date), 0)::text AS before
        FROM (${collectionRecords(tx, p, today, prior, confirmed)}) b`,
    tx<{ label: string; amount: string }[]>`
      SELECT category AS label, sum(amount)::text AS amount FROM (${categoryRecords(tx, p, today, from)}) c GROUP BY category_id, category ORDER BY sum(amount) DESC, category`,
    tx<{ unit_id: string; unit: string; id: string | null; status: string | null }[]>`
      SELECT * FROM (${outstationSubmissions(tx, p, today, overviewDates(today).week)}) s ORDER BY unit, unit_id`,
    tx<{ n: number }[]>`SELECT count(*)::int AS n FROM (${collectionRecords(tx, p, today, null, ["returned"])}) b`,
  ]);
  return { now: BigInt(total.now), before: BigInt(total.before), from, categories: categories.map((c) => ({ label: c.label, amount: BigInt(c.amount) })), submissions, returned: returned.n };
}

export async function pulse(tx: Tx, p: Principal, today: string, now = new Date()) {
  const has = (perm: string) => can(p, perm), sides = (["receivable", "payable"] as const).filter((s) => has(SIDES[s].view));
  // Sent together over one connection, so the page waits for one round trip rather than one per part.
  const [m, c, invoices, vehicles, trips, drivers, priests] = await Promise.all([
    has(journalView) ? money(tx, p, today) : null,
    has(collectionView) ? collections(tx, p, today) : null,
    sides.length ? listInvoices(tx, p, { status: "approved" }) : [],
    has("fleet.vehicle.view") ? loadVehicles(tx, p, today) : null,
    has("fleet.trip.view") ? listTrips(tx, p, { status: ["approved", "in_progress"], limit: 300 }) : null,
    has("fleet.driver.view") ? listDrivers(tx, p) : [],
    has(CLERGY.view) ? listClergy(tx, p, today) : null,
  ]);
  const until = addDays(today, HORIZON), soon = (d: string | null | undefined): d is string => !!d && d >= today && d <= until;
  const attention: Attention[] = [], upcoming: Upcoming[] = [];

  for (const b of m?.closed ?? []) attention.push({ key: `books-${b.id}`, area: "books", urgent: true, title: `${b.name}: no open month`,
    detail: "Nothing dated today can be posted until an accountant opens it", href: `/accounting/close?fe=${b.id}` });

  // Vehicles -----------------------------------------------------------------
  const active = (vehicles ?? []).filter((v) => v.status === "active");
  const bare = has("fleet.insurance.view") ? active.filter((v) => v.cover === "expired" || v.cover === "uninsured") : [];
  if (bare.length) attention.push({ key: "uninsured", area: "vehicle", urgent: true, title: `${many(bare.length, "vehicle has", "vehicles have")} no insurance`,
    detail: names(bare.map((v) => v.registration_no)), href: "/fleet/insurance" });
  const out = (trips ?? []).filter((t) => t.status === "in_progress");
  const late = out.filter((t) => new Date(t.return_at) < now);
  if (late.length) attention.push({ key: "late", area: "vehicle", urgent: true, title: `${many(late.length, "vehicle is", "vehicles are")} late back`,
    detail: names(late.map((t) => `${t.registration_no} from ${t.destination}`), 2), href: late.length === 1 ? `/fleet/trips/${late[0].id}` : "/fleet/logistics?tab=trips" });
  if (has("fleet.insurance.view")) for (const v of active) if (v.cover === "expiring" && soon(v.policy_end))
    upcoming.push({ key: `policy-${v.id}`, area: "vehicle", date: v.policy_end, title: `${v.registration_no} insurance ends`, detail: v.insurer ?? "", href: `/fleet/vehicles/${v.id}` });
  for (const t of trips ?? []) if (t.status === "approved" && new Date(t.depart_at) >= now) {
    const day = new Date(new Date(t.depart_at).getTime() + 3 * 3600_000).toISOString().slice(0, 10);
    if (soon(day)) upcoming.push({ key: `trip-${t.id}`, area: "trip", date: day, title: `${t.registration_no} to ${t.destination}`, detail: t.requesting_unit, href: `/fleet/trips/${t.id}` });
  }
  const working = drivers.filter((d) => d.status === "active"), lapsed = working.filter((d) => d.expires_on && d.expires_on < today);
  if (lapsed.length) attention.push({ key: "licences", area: "driver", urgent: true, title: `${many(lapsed.length, "driver's licence has", "drivers' licences have")} expired`,
    detail: names(lapsed.map((d) => d.name)), href: "/fleet/logistics?tab=drivers" });
  for (const d of working) if (soon(d.expires_on)) upcoming.push({ key: `licence-${d.id}`, area: "driver", date: d.expires_on, title: `${d.name}'s licence ends`, detail: "Driving licence", href: "/fleet/logistics?tab=drivers" });

  // Money --------------------------------------------------------------------
  const receivable = sides.includes("receivable") ? owed(invoices, "receivable", today) : null, payable = sides.includes("payable") ? owed(invoices, "payable", today) : null;
  if (payable?.overdueCount) attention.push({ key: "bills", area: "money", urgent: true, title: `${many(payable.overdueCount, "bill is", "bills are")} overdue`,
    detail: names([...new Set(invoices.filter((r) => r.side === "payable" && r.balance > 0n && r.due_date < today).map((r) => r.party_name))]), href: "/finance/payables?tab=ageing" });
  if (receivable?.overdueCount) attention.push({ key: "invoices", area: "money", urgent: false, title: `${many(receivable.overdueCount, "customer invoice is", "customer invoices are")} overdue`,
    detail: names([...new Set(invoices.filter((r) => r.side === "receivable" && r.balance > 0n && r.due_date < today).map((r) => r.party_name))]), href: "/finance/receivables?tab=ageing" });
  for (const r of invoices) if (sides.includes(r.side) && r.balance > 0n && soon(r.due_date)) upcoming.push({ key: `invoice-${r.id}`, area: "money", date: r.due_date,
    title: r.side === "payable" ? `Pay ${r.party_name}` : `${r.party_name} should pay`, detail: r.number, href: `${SIDES[r.side].base}/${r.id}` });
  if (c?.returned) attention.push({ key: "returned", area: "collection", urgent: false, title: `${many(c.returned, "collection", "collections")} sent back for correction`,
    detail: "Waiting for the outstation or parish", href: "/dashboard/queues?status=returned" });

  // Priests ------------------------------------------------------------------
  const living = (priests ?? []).filter((x) => x.status !== "deceased");
  for (const x of living) if (soon(x.expected_return_on)) upcoming.push({ key: `priest-${x.id}`, area: "priest", date: x.expected_return_on, title: `${x.name} expected back`,
    detail: x.place ?? CLERGY_STATUS[x.status ?? ""]?.label ?? "", href: `/welfare/clergy/${x.id}` });
  const order = [...Object.keys(CLERGY_STATUS).filter((k) => k !== "deceased"), null];
  const clergy = priests && order.map((k) => ({ label: k ? CLERGY_STATUS[k].label : "Not recorded", count: living.filter((x) => x.status === k).length })).filter((x) => x.count > 0);

  const outIds = new Set(out.map((t) => t.vehicle_id));
  return {
    cash: m?.cash ?? null, flow: m?.flow ?? null, collections: c, receivable, payable, clergy, clergyTotal: living.length,
    fleet: vehicles && { total: active.length, out: trips && active.filter((v) => outIds.has(v.id)).length, covered: has("fleet.insurance.view") ? active.length - bare.length : null,
      trips: out.sort((a, b) => +new Date(a.return_at) - +new Date(b.return_at)).map((t) => ({ id: t.id, registration_no: t.registration_no, destination: t.destination, driver: t.driver, return_at: t.return_at, late: new Date(t.return_at) < now })) },
    attention: attention.sort((a, b) => Number(b.urgent) - Number(a.urgent)),
    upcoming: upcoming.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title)),
    /** Whole-diocese view, for wording only. */
    wide: scopeFor(p, "dashboard.dashboard.view") === "all",
  };
}
export type Pulse = Awaited<ReturnType<typeof pulse>>;
