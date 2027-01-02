import Link from "next/link";
import {
  ArrowRight, BookOpen, CalendarClock, CarFront, ChevronRight, CircleCheck, Church, HandCoins, IdCard, TrendingDown, TrendingUp, TriangleAlert, Wallet, type LucideIcon,
} from "lucide-react";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { myApprovals } from "@/lib/approvals";
import { Badge, Card, NoAccess, fmtDate } from "@/components/ui";
import { MoneyFlow } from "@/components/dashboard/MoneyFlow";
import { BATCH_STATUS } from "@/lib/collections/catalog";
import { todayIn } from "@/lib/fleet/queries";
import { kes } from "@/lib/format";
import { hiddenWidgets } from "@/lib/widgets";
import { dashboardView, overviewRecordsHref } from "@/lib/dashboard-overview";
import { HORIZON, pulse, type Owed, type Upcoming } from "@/lib/dashboard-pulse";

const AREA: Record<Upcoming["area"], LucideIcon> = { vehicle: CarFront, trip: CarFront, driver: IdCard, money: Wallet, books: BookOpen, collection: HandCoins, priest: Church };
const shillings = (minor: bigint) => Number(minor) / 100;
const MORE = "inline-flex min-h-11 items-center gap-1 text-sm font-bold text-ocean underline-offset-2 hover:underline lg:min-h-8";

function Tile({ label, value, href, children }: { label: string; value: string; href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="flex min-w-0 flex-col rounded-2xl border border-ice-200 bg-white p-3.5 shadow-sm hover:border-ocean/50 sm:p-4">
      <span className="text-xs font-bold text-ink/70">{label}</span>
      <span className="mt-1 text-base font-black tabular-nums text-ocean sm:text-xl">{value}</span>
      <span className="mt-1 text-xs font-semibold text-ink/70">{children}</span>
    </Link>
  );
}

/** Direction in words as well as an arrow. */
function Change({ now, before }: { now: bigint; before: bigint }) {
  if (before === now) return <>Same as {HORIZON} days ago</>;
  const up = now > before, Arrow = up ? TrendingUp : TrendingDown;
  return <span className="inline-flex items-center gap-1"><Arrow aria-hidden className="h-3.5 w-3.5 shrink-0" />{up ? "Up" : "Down"} {kes(shillings(up ? now - before : before - now))} in {HORIZON} days</span>;
}
const OwedNote = ({ o, none }: { o: Owed; none: string }) => o.count === 0 ? <>{none}</>
  : o.overdue > 0n ? <span className="text-amber-900">{kes(shillings(o.overdue))} overdue</span> : <>None overdue</>;

/** Ranked amounts in one colour: length carries the size, words carry the name. */
function Bars({ rows }: { rows: { label: string; size: number; text: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.size));
  return (
    <ul className="space-y-3 text-sm">
      {rows.map((r) => (
        <li key={r.label}>
          <div className="flex justify-between gap-3"><span className="font-semibold">{r.label}</span><span className="font-bold tabular-nums text-ocean">{r.text}</span></div>
          <div className="mt-1 h-2 rounded-full bg-ice"><div className="h-2 rounded-full bg-ocean" style={{ width: `${Math.max(2, (r.size / max) * 100)}%` }} /></div>
        </li>
      ))}
    </ul>
  );
}

const Row = ({ href, icon: I, title, detail, end, urgent = false }: { href: string; icon: LucideIcon; title: string; detail: string; end?: React.ReactNode; urgent?: boolean }) => (
  <li>
    <Link href={href} className="flex min-h-14 items-center gap-3 rounded-xl px-2 py-2 hover:bg-ice/60">
      <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-full ${urgent ? "bg-amber-100 text-amber-900" : "bg-ice text-ocean"}`}><I aria-hidden className="h-5 w-5" /></span>
      <span className="min-w-0 flex-1"><span className="block text-sm font-bold text-ocean">{title}</span>{detail && <span className="block text-xs text-ink/70">{detail}</span>}</span>
      {end ?? <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-ink/50" />}
    </Link>
  </li>
);

export default async function OverviewSection({ navigation }: { navigation?: React.ReactNode }) {
  const ctx = await requireContext();
  const p = ctx.principal, tz = ctx.tenant.timezone;
  if (!can(p, dashboardView)) return <NoAccess />;
  const today = todayIn(tz), now = new Date();
  const { d, hidden, approvals } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const [d, hidden, approvals] = await Promise.all([pulse(tx, p, today, now), hiddenWidgets(tx, p.userId), myApprovals(tx, p)]);
    return { d, hidden, approvals };
  });
  const show = (code: string) => !hidden.has(code);
  const clock = (at: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(at));
  const when = (at: Date) => `${fmtDate(new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(at))).replace(/ \d{4}$/, "")}, ${clock(at)}`;
  const hour = Number(clock(now).slice(0, 2)), greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const date = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(now);
  const days = (to: string) => { const n = Math.round((Date.parse(to) - Date.parse(today)) / 86400_000); return n === 0 ? "Today" : n === 1 ? "Tomorrow" : `In ${n} days`; };

  const c = d.collections, flow = d.flow?.map((f) => {
    const at = new Date(`${f.month}-01T00:00:00Z`), part = (month: "short" | "long") => at.toLocaleDateString("en-GB", { month, timeZone: "UTC" });
    return { label: part("short"), name: `${part("long")} ${f.month.slice(0, 4)}`, income: shillings(f.income), expense: shillings(f.expense) };
  }) ?? [];
  const lastBusy = flow.findLastIndex((f) => f.income !== 0 || f.expense !== 0);
  const categories = (c?.categories ?? []).slice(0, 5).map((x) => ({ label: x.label, size: shillings(x.amount), text: kes(shillings(x.amount), false) }));
  const sent = c?.submissions.filter((s) => s.id).length ?? 0;
  const tiles = [
    d.cash && d.cash.books > 0 && show("kpi-cash") && <Tile key="cash" label="Cash and bank" value={kes(shillings(d.cash.now), false)} href="/accounting/statements?tab=balance"><Change now={d.cash.now} before={d.cash.before} /></Tile>,
    c && show("kpi-collections") && <Tile key="col" label={`Collections, last ${HORIZON} days`} value={kes(shillings(c.now), false)} href="/finance/collections">
      {c.before === 0n ? `None in the ${HORIZON} days before` : c.now === c.before ? `Same as the ${HORIZON} days before` : `${c.now > c.before ? "Up" : "Down"} from ${kes(shillings(c.before))} before`}</Tile>,
    d.receivable && show("kpi-owed") && <Tile key="owed" label="Owed to us" value={kes(shillings(d.receivable.total), false)} href="/finance/receivables?tab=ageing"><OwedNote o={d.receivable} none="No unpaid invoices" /></Tile>,
    d.payable && show("kpi-bills") && <Tile key="bills" label="We owe" value={kes(shillings(d.payable.total), false)} href="/finance/payables?tab=ageing"><OwedNote o={d.payable} none="No unpaid bills" /></Tile>,
  ].filter(Boolean);

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-3xl bg-ocean px-5 py-5 text-white sm:px-6">
        <div>
          <p className="text-sm text-ice/85">{date}</p>
          <p className="text-xl font-extrabold sm:text-2xl">{greeting}, {ctx.user.displayName}</p>
          <p className="mt-1 text-sm text-ice/85">{approvals.length ? `${approvals.length} ${approvals.length === 1 ? "item needs" : "items need"} your decision.` : "Nothing is waiting for your decision."}</p>
        </div>
        <Link href={approvals.length ? "/approvals" : "/home"} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-mint px-4 text-sm font-extrabold text-ocean-950 hover:bg-mint-600">
          {approvals.length ? "Review now" : "Quick stats"} <ArrowRight aria-hidden className="h-4 w-4" />
        </Link>
      </header>
      <div className="[&>nav]:mb-0">{navigation}</div>

      {tiles.length > 0 && <div className={`grid grid-cols-2 gap-3 sm:gap-4 ${tiles.length === 4 ? "xl:grid-cols-4" : tiles.length === 3 ? "xl:grid-cols-3" : ""}`}>{tiles}</div>}

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-5">
          {show("attention") && (
            <Card title="Needs attention">
              {d.attention.length ? <ul className="-mx-2">{d.attention.map((a) => (
                <Row key={a.key} href={a.href} icon={a.urgent ? TriangleAlert : AREA[a.area]} title={a.title} detail={a.detail} urgent={a.urgent} end={a.urgent ? <Badge tone="amber">Urgent</Badge> : undefined} />))}</ul>
                : <p className="flex items-center gap-2 text-sm font-semibold text-ink/80"><CircleCheck aria-hidden className="h-5 w-5 text-mint-600" />All clear. Nothing is late or expired.</p>}
            </Card>
          )}
          {show("chart-money") && d.flow && (
            <Card title="Money in and out">
              {lastBusy >= 0 ? <MoneyFlow data={flow} start={lastBusy} /> : <p className="text-sm text-ink/70">Nothing has been posted in the last six months.</p>}
              {lastBusy >= 0 && <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4">
                <p className="text-xs text-ink/70">Posted entries{d.cash && d.cash.books > 1 ? ` in ${d.cash.books} sets of books. Money sent between them counts in both` : ""}.</p>
                <Link href="/accounting/statements" className={MORE}>Income statement</Link></div>}
            </Card>
          )}
          {show("chart-categories") && c && (
            <Card title={`Collections by type, last ${HORIZON} days`}>
              {categories.length ? <Bars rows={categories} /> : <p className="text-sm text-ink/70">No verified collections since {fmtDate(c.from)}.</p>}
              {(c.categories.length > 5) && <Link href="/finance/collections" className={MORE}>{c.categories.length - 5} more</Link>}
            </Card>
          )}
        </div>
        <div className="space-y-5">
          {show("coming-up") && (
            <Card title="Coming up">
              {d.upcoming.length ? <ul className="-mx-2">{d.upcoming.slice(0, 6).map((u) => (
                <Row key={u.key} href={u.href} icon={AREA[u.area] ?? CalendarClock} title={u.title} detail={u.detail}
                  end={<span className="shrink-0 text-right text-xs"><span className="block font-bold text-ocean">{days(u.date)}</span><span className="text-ink/70">{fmtDate(u.date).replace(/ \d{4}$/, "")}</span></span>} />))}</ul>
                : <p className="text-sm text-ink/70">Nothing is due in the next {HORIZON} days.</p>}
              {d.upcoming.length > 6 && <p className="mt-1 text-xs text-ink/70">And {d.upcoming.length - 6} more in the next {HORIZON} days.</p>}
            </Card>
          )}
          {show("fleet-today") && d.fleet && d.fleet.total > 0 && (
            <Card title="Vehicles now" actions={<Link href="/fleet/logistics?tab=trips" className={MORE}>Workbook</Link>}>
              <dl className="grid grid-cols-3 gap-2 text-center">
                {[["In use", d.fleet.total], ["Out now", d.fleet.out], ["Insured", d.fleet.covered]].filter(([, v]) => v !== null).map(([l, v]) => (
                  <div key={l} className="flex flex-col-reverse rounded-xl bg-ice/60 py-2.5"><dt className="text-xs font-semibold text-ink/70">{l}</dt><dd className="text-xl font-black tabular-nums text-ocean">{v}</dd></div>))}
              </dl>
              {d.fleet.trips.length > 0 && <ul className="-mx-2 mt-2">{d.fleet.trips.slice(0, 4).map((t) => (
                <Row key={t.id} href={`/fleet/trips/${t.id}`} icon={CarFront} urgent={t.late} title={`${t.registration_no} to ${t.destination}`} detail={`${t.driver ?? "No driver named"}, due ${when(t.return_at)}`}
                  end={t.late ? <Badge tone="amber">Late</Badge> : undefined} />))}</ul>}
            </Card>
          )}
          {show("submissions") && c && c.submissions.length > 0 && (
            <Card title="Outstations this week" actions={<span className="text-sm font-bold text-ocean">{sent} of {c.submissions.length} sent</span>}>
              <ul className="divide-y divide-ice-200">{[...c.submissions].sort((a, b) => Number(!!a.id) - Number(!!b.id)).slice(0, 8).map((s) => (
                <li key={s.unit_id} className="flex min-h-11 items-center justify-between gap-3 text-sm">
                  {s.id ? <Link className="font-semibold text-ocean underline-offset-2 hover:underline" href={`/finance/collections/${s.id}`}>{s.unit}</Link> : <span className="font-semibold">{s.unit}</span>}
                  <Badge tone={s.status ? BATCH_STATUS[s.status]?.tone : "grey"}>{s.status ? BATCH_STATUS[s.status]?.label : "Not sent"}</Badge>
                </li>))}</ul>
              {c.submissions.length > 8 && <Link href={overviewRecordsHref("submissions", today)} className={MORE}>See all</Link>}
            </Card>
          )}
          {show("clergy-status") && !!d.clergy?.length && (
            <Card title="Priests" actions={<Link href="/welfare/clergy" className={MORE}>{d.clergyTotal} in all</Link>}>
              <Bars rows={d.clergy.map((x) => ({ label: x.label, size: x.count, text: String(x.count) }))} />
            </Card>
          )}
        </div>
      </div>
      <p className="flex flex-wrap items-center justify-between gap-x-4 text-xs text-ink/70">
        <span>Figures as at {clock(now)} today.</span>
        <Link href={overviewRecordsHref("reports", today)} className={MORE}>Detailed records</Link>
      </p>
    </div>
  );
}
