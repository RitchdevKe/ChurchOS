import Link from "next/link";
import { ArrowUpRight, Building2, ClipboardCheck, HandCoins, Wallet } from "lucide-react";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { Badge, Card, NoAccess, Table, Td, btnMint, fmtDateTime } from "@/components/ui";
import { Donut, GroupedBars } from "@/components/dashboard/Charts";
import { BATCH_STATUS } from "@/lib/collections/catalog";
import { money } from "@/lib/accounting/catalog";
import { todayIn } from "@/lib/fleet/queries";
import { hiddenWidgets } from "@/lib/widgets";
import {
  collectionView, journalView, overviewRecordsHref, overviewTotals, ownActivity, ownRoles, requestView,
} from "@/lib/dashboard-overview";

function Kpi({ label, value, icon, href, children }: {
  label: string; value: React.ReactNode; icon: React.ReactNode; href: string; children: React.ReactNode;
}) {
  return (
    <Link href={href} className="block rounded-xl border border-ice-200 bg-ice/30 p-4 hover:border-ocean/40 hover:bg-ice/60">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-xs font-extrabold uppercase tracking-wider text-ink/70">{label}</div>
          <div className="mt-2 text-2xl font-black tabular-nums text-ocean">{value}</div>
        </div>
        <span className="shrink-0 rounded-xl bg-ice p-2 text-ocean">{icon}</span>
      </div>
      <p className="mt-2 text-xs font-semibold text-ink/70">{children}</p>
    </Link>
  );
}

const RecordsLink = ({ href }: { href: string }) => (
  <Link href={href} className={btnMint}>View records <ArrowUpRight aria-hidden className="h-3.5 w-3.5" /></Link>
);

export default async function OverviewSection({ navigation }: { navigation?: React.ReactNode }) {
  const ctx = await requireContext();
  const p = ctx.principal;
  if (!can(p, "dashboard.dashboard.view")) return <NoAccess />;
  const today = todayIn(ctx.tenant.timezone);
  const { data, hidden, roles, activity } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const [data, hidden, roles, activity] = await Promise.all([
      overviewTotals(tx, p, today),
      hiddenWidgets(tx, p.userId),
      tx<{ id: string; name: string; scope_type: string; unit: string | null; fe: string | null }[]>`
        SELECT * FROM (${ownRoles(tx, p.userId)}) r ORDER BY name, id`,
      tx<{ id: string; occurred_at: Date; action: string; outcome: string }[]>`
        SELECT * FROM (${ownActivity(tx, p.userId)}) a ORDER BY id DESC`,
    ]);
    return { data, hidden, roles, activity };
  });
  const show = (code: string, permission?: string) => !hidden.has(code) && (!permission || can(p, permission));
  const href = (view: string) => overviewRecordsHref(view, today);
  const month = today.slice(0, 7);
  const collections = data.months.find((m) => m.month === month)?.amount ?? "0";
  const labels = ctx.tenant.labels;
  const units = Object.fromEntries(data.structure.map((r) => [r.kind, r.count]));
  const categories = data.categories.slice(0, 4).map((r) => ({ label: r.label, value: Number(r.amount) / 100 }));
  if (data.categories.length > 4) categories.push({
    label: "All other categories", value: Number(data.categories.slice(4).reduce((sum, r) => sum + BigInt(r.amount), 0n)) / 100,
  });
  const trend = Array.from({ length: Number(today.slice(5, 7)) }, (_, index) => {
    const day = new Date(Date.UTC(Number(today.slice(0, 4)), index, 1));
    const row = data.months.find((r) => r.month === day.toISOString().slice(0, 7));
    return { label: day.toLocaleDateString("en-KE", { month: "short", timeZone: "UTC" }),
      values: [Number(row?.amount ?? 0) / 100, Number(row?.posted ?? 0) / 100] };
  });
  const queues = [
    { view: "collection-queue", status: "submitted", label: "Collections to verify", count: data.queue.submitted, permission: collectionView },
    { view: "collection-queue", status: "returned", label: "Collections returned for correction", count: data.queue.returned, permission: collectionView },
    { view: "journal-queue", label: "Journals awaiting approval", count: data.queue.journals, permission: journalView },
  ].filter((q) => can(p, q.permission));

  return (
    <div className="space-y-5">
      <Card title="At a glance" actions={
        <Link className="inline-flex items-center gap-1.5 rounded-xl bg-ocean px-4 py-2 text-sm font-bold text-white hover:bg-ocean-700"
          href={href("reports")}>Open reports <ArrowUpRight aria-hidden className="h-4 w-4" /></Link>
      }>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {show("kpi-structure", "registration.org_unit.view") &&
            <Kpi label={labels.parish_plural ?? "Parishes"} value={units.parish ?? 0} href={href("structure")}
              icon={<Building2 aria-hidden className="h-5 w-5" />}>
              {units.outstation ?? 0} {labels.outstation_plural ?? "outstations"} · {units.deanery ?? 0} {labels.deanery_plural ?? "deaneries"}
            </Kpi>}
          {show("kpi-collections", collectionView) &&
            <Kpi label="Collections this month" value={`KES ${money(collections)}`} href={href("collections")}
              icon={<HandCoins aria-hidden className="h-5 w-5" />}>Verified and posted batches</Kpi>}
          {show("kpi-remittances", journalView) &&
            <Kpi label="Posted expenses this month" value={`KES ${money(data.expenses.amount)}`} href={href("expenses")}
              icon={<Wallet aria-hidden className="h-5 w-5" />}>{data.expenses.count} journals with expense entries</Kpi>}
          {show("kpi-awaiting", requestView) &&
            <Kpi label="Open expense requests" value={data.requests.count} href={href("requests")}
              icon={<ClipboardCheck aria-hidden className="h-5 w-5" />}>KES {money(data.requests.amount)} reserved</Kpi>}
        </div>
      </Card>

      <div className="[&>nav]:mb-0">{navigation}</div>

      <div className="grid gap-5 xl:grid-cols-3">
        {show("chart-collections", collectionView) &&
          <Card title="Collections this year" className="xl:col-span-2" actions={<RecordsLink href={href("trend")} />}>
            {data.months.length ? <GroupedBars data={trend} series={["Confirmed (KES)", "Posted to the books (KES)"]} />
              : <p className="text-sm text-ink/70">No confirmed collections this year.</p>}
          </Card>}
        {show("chart-categories", collectionView) &&
          <Card title="Collections by category this month" actions={<RecordsLink href={href("categories")} />}>
            {categories.length ? <Donut data={categories} centreLabel="Confirmed" />
              : <p className="text-sm text-ink/70">No confirmed collection lines this month.</p>}
          </Card>}
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        {show("submissions", collectionView) &&
          <Card title="Outstation submissions this week" actions={<RecordsLink href={href("submissions")} />}>
            {data.submissions.length ? <ul className="space-y-2">
              {data.submissions.map((row) => (
                <li key={row.unit_id} className="flex items-center justify-between gap-3 rounded-lg bg-ice/50 px-3 py-2 text-sm">
                  {row.id ? <Link className="font-semibold text-ocean underline" href={`/finance/collections/${row.id}`}>{row.unit}</Link>
                    : <span>{row.unit}</span>}
                  <Badge tone={row.status ? BATCH_STATUS[row.status]?.tone : "grey"}>
                    {row.status ? BATCH_STATUS[row.status]?.label : "No submission"}
                  </Badge>
                </li>
              ))}
            </ul> : <p className="text-sm text-ink/70">No outstations in your collections scope.</p>}
          </Card>}
        {show("fund-mix", "registration.fund.view") &&
          <Card title="Active funds" actions={<RecordsLink href={href("funds")} />}>
            {data.funds.length ? <dl className="space-y-2">
              {data.funds.map((row) => <div key={row.restriction} className="flex justify-between gap-3 text-sm">
                <dt className="capitalize">{row.restriction}</dt><dd className="font-bold">{row.count}</dd>
              </div>)}
            </dl> : <p className="text-sm text-ink/70">No active funds in your scope.</p>}
          </Card>}
        {show("priority-actions") && queues.length > 0 &&
          <Card title="Workflow queues">
            <ul className="space-y-2">{queues.map((q) => (
              <li key={q.label}>
                <Link href={href(q.view) + (q.status ? `&status=${q.status}` : "")}
                  className="flex justify-between gap-3 rounded-lg bg-ice/50 px-3 py-2 text-sm font-semibold text-ocean hover:underline">
                  {q.label} <span>{q.count}</span>
                </Link>
              </li>
            ))}</ul>
          </Card>}
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        {show("my-roles") && <Card title="Your roles and scope" actions={<RecordsLink href={href("roles")} />}>
          <Table head={["Role", "Scope"]} empty="No roles assigned.">
            {roles.map((r) => <tr key={r.id}><Td>{r.name}</Td>
              <Td>{r.scope_type === "tenant" ? "Whole diocese" : r.unit ?? r.fe}</Td></tr>)}
          </Table>
        </Card>}
        {show("my-activity") && <Card title="Your recent activity" actions={<RecordsLink href={href("activity")} />}>
          <Table head={["When", "Action", "Outcome"]} empty="No recent activity.">
            {activity.map((e) => <tr key={e.id}>
              <Td>{fmtDateTime(e.occurred_at, ctx.tenant.timezone)}</Td><Td>{e.action}</Td>
              <Td><Badge tone={e.outcome === "success" ? "mint" : "amber"}>{e.outcome}</Badge></Td>
            </tr>)}
          </Table>
        </Card>}
      </div>
    </div>
  );
}
