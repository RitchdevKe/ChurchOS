import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { kes } from "@/lib/fleet/catalog";
import { todayIn } from "@/lib/fleet/queries";
import { ALLOWANCE_KINDS, CLERGY, CLERGY_STATUS, isMonth, listAllowances, listClergy, monthLabel } from "@/lib/clergy/clergy";
import { FeaturePage } from "@/components/FeaturePage";
import { Badge, Card, Field, NoAccess, btnGhost, btnPrimary, fmtDate } from "@/components/ui";

export const metadata = { title: "Priests · Welfare" };

async function Priests({ show }: { show?: string }) {
  const ctx = await requireContext();
  if (!can(ctx.principal, CLERGY.view)) return <NoAccess />;
  const rows = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) => listClergy(tx, ctx.principal, todayIn(ctx.tenant.timezone)));
  const key = (s: string | null) => s ?? "none";
  const label = (k: string) => (k === "none" ? "Not recorded" : CLERGY_STATUS[k].label);
  const keys = [...new Set(rows.map((r) => key(r.status)))].sort((a, b) => [...Object.keys(CLERGY_STATUS), "none"].indexOf(a) - [...Object.keys(CLERGY_STATUS), "none"].indexOf(b));
  const active = show && keys.includes(show) ? show : null;
  const list = active ? rows.filter((r) => key(r.status) === active) : rows;
  const chip = (on: boolean) => `flex min-h-11 shrink-0 items-center rounded-full border px-4 text-sm font-bold sm:min-h-9 ${on ? "border-ocean bg-ocean text-white" : "border-ice-200 bg-white text-ocean"}`;
  return (
    <>
      <nav aria-label="Filter by status" className="mb-4 flex gap-2 overflow-x-auto pb-1">
        <Link href="/welfare/clergy" className={chip(!active)} aria-current={!active ? "page" : undefined}>All {rows.length}</Link>
        {keys.map((k) => <Link key={k} href={`/welfare/clergy?show=${k}`} className={chip(active === k)} aria-current={active === k ? "page" : undefined}>{label(k)} {rows.filter((r) => key(r.status) === k).length}</Link>)}
      </nav>
      <ul className="grid gap-2 md:grid-cols-2">
        {list.map((r) => (
          <li key={r.id}>
            <Link href={`/welfare/clergy/${r.id}`} className="flex h-full items-center gap-3 rounded-2xl border border-ice-200 bg-white p-4 shadow-sm hover:border-ocean/40">
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2"><span className="font-extrabold text-ocean">{r.name}</span>
                  <Badge tone={r.status ? CLERGY_STATUS[r.status].tone : "amber"}>{label(key(r.status))}</Badge>{r.death === "reported" && <Badge tone="amber">Death reported</Badge>}</span>
                <span className="mt-0.5 block text-sm text-ink/75">{r.unit}{r.place ? ` · ${r.place}` : ""}</span>
                <span className="block text-xs text-ink/65">{r.since ? `Since ${fmtDate(r.since)}` : ""}{r.expected_return_on ? ` · back ${fmtDate(r.expected_return_on)}` : ""}</span>
              </span>
              {r.monthly_minor !== "0" && <span className="shrink-0 text-right text-sm font-extrabold tabular-nums text-ocean">{kes(r.monthly_minor)}<span className="block text-xs font-normal text-ink/65">a month</span></span>}
              <ChevronRight aria-hidden className="h-5 w-5 shrink-0 text-ocean/50" />
            </Link>
          </li>
        ))}
      </ul>
      {!list.length && <Card><p className="text-sm text-ink/70">No priests are registered yet.</p></Card>}
    </>
  );
}

async function Monthly({ month }: { month?: string }) {
  const ctx = await requireContext();
  if (!can(ctx.principal, CLERGY.view)) return <NoAccess />;
  const m = month && isMonth(month) ? month : todayIn(ctx.tenant.timezone).slice(0, 7);
  const rows = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) => listAllowances(tx, ctx.principal, { month: m }));
  const people = [...new Set(rows.map((r) => r.person_id))].map((id) => rows.filter((r) => r.person_id === id));
  const sum = (list: { monthly_minor: string }[]) => list.reduce((n, r) => n + BigInt(r.monthly_minor), 0n).toString();
  return (
    <>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <form className="flex items-end gap-2"><input type="hidden" name="tab" value="monthly" /><Field label="Month" name="month" type="month" defaultValue={m} /><button className={btnGhost}>Show</button></form>
        {can(ctx.principal, CLERGY.export) && rows.length > 0 && <a href={`/api/allowances/export?month=${m}`} className={btnPrimary}>Download for HR</a>}
      </div>
      <Card title={monthLabel(m)}>
        <p className="mb-4 text-2xl font-black tabular-nums text-ocean">{kes(sum(rows))}<span className="ml-2 text-sm font-semibold text-ink/70">for {people.length} {people.length === 1 ? "priest" : "priests"}</span></p>
        <ul className="divide-y divide-ice-200">
          {people.map((list) => (
            <li key={list[0].person_id} className="flex items-start justify-between gap-3 py-3">
              <span><Link href={`/welfare/clergy/${list[0].person_id}`} className="font-bold text-ocean hover:underline">{list[0].person}</Link>
                <span className="block text-sm text-ink/75">{list.map((r) => `${ALLOWANCE_KINDS[r.kind]} ${kes(r.monthly_minor)}`).join(", ")}</span></span>
              <span className="shrink-0 font-extrabold tabular-nums text-ocean">{kes(sum(list))}</span>
            </li>
          ))}
        </ul>
        {!rows.length && <p className="text-sm text-ink/70">No approved allowances for this month.</p>}
        <p className="mt-4 border-t border-ice-200 pt-3 text-xs text-ink/65">HR and payroll pay these. Church OS records what was approved and does not send money.</p>
      </Card>
    </>
  );
}

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string; show?: string; month?: string }> }) {
  const { tab, show, month } = await searchParams;
  return <FeaturePage moduleSlug="welfare" subSlug="clergy" tab={tab} sections={{ priests: () => <Priests show={show} />, monthly: () => <Monthly month={month} /> }} />;
}
