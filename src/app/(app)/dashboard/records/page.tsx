import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, NoAccess, Table, Td, btnMint, fmtDate, fmtDateTime } from "@/components/ui";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { todayIn } from "@/lib/fleet/queries";
import { BATCH_STATUS } from "@/lib/collections/catalog";
import { money } from "@/lib/accounting/catalog";
import {
  categoryRecords, collectionQueue, collectionRecords, collectionView, confirmed, dashboardView,
  outstationSubmissions, overviewDates, overviewRecordsHref, ownActivity, ownRoles, visibleFunds, visibleUnits,
} from "@/lib/dashboard-overview";
import { isKpi, kpiMetrics, kpiRecords, kpiTabs } from "@/lib/dashboard-kpis";

const reports = {
  trend: { title: "Confirmed collections this year", permission: collectionView },
  categories: { title: "Collection lines by category this month", permission: collectionView },
  submissions: { title: "Latest outstation submissions this week", permission: collectionView },
  structure: { title: "Organisation units", permission: "registration.org_unit.view" },
  funds: { title: "Active funds", permission: "registration.fund.view" },
  roles: { title: "Your roles and scope" },
  activity: { title: "Your recent activity" },
  ...kpiMetrics,
} as const;

type Report = keyof typeof reports;
type RecordRow = {
  id: string | null; label: string; unit?: string | null; day?: string | Date | null;
  owner?: string | null; detail?: string | null; amount?: string | null;
  href?: string | null; total: number; sum: string | null;
};
const pageSize = 50;

export default async function Page({ searchParams }: {
  searchParams: Promise<{ view?: string; asOf?: string; page?: string; status?: string; from?: string }>;
}) {
  const [ctx, query] = await Promise.all([requireContext(), searchParams]);
  const p = ctx.principal;
  if (!can(p, dashboardView)) return <NoAccess />;
  const today = todayIn(ctx.tenant.timezone);
  const date = typeof query.asOf === "string" && /^\d{4}-\d{2}-\d{2}$/.test(query.asOf) && query.asOf <= today
    ? new Date(`${query.asOf}T00:00:00Z`) : null;
  const cutoff = date && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === query.asOf ? query.asOf : today;
  const view = typeof query.view === "string" ? query.view : "reports";
  const from = query.from === kpiTabs.financial || query.from === kpiTabs.operational ? query.from : null;
  const backHref = from ? `/dashboard?tab=${from}` : "/dashboard";
  const backLabel = from === kpiTabs.financial ? "Back to Financial KPIs" : from === kpiTabs.operational ? "Back to Operational KPIs" : "Back to Overview";
  if (view === "reports") return (
    <Card title="Overview reports" actions={<Link className={btnMint} href="/dashboard">Back to Overview</Link>}>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {Object.entries(reports).filter(([, report]) => !("permission" in report) || can(p, report.permission)).map(([key, report]) =>
          <Link key={key} className="rounded-xl border border-ice-200 p-4 font-bold text-ocean hover:bg-ice"
            href={overviewRecordsHref(key, cutoff)}>{report.title}</Link>)}
      </div>
    </Card>
  );
  if (!Object.hasOwn(reports, view)) notFound();
  const key = view as Report;
  const report = reports[key];
  if ("permission" in report && !can(p, report.permission)) return <NoAccess />;
  const page = typeof query.page === "string" && /^[1-9]\d{0,5}$/.test(query.page) ? Number(query.page) : 1;
  const status = view === "collection-queue" && typeof query.status === "string" && collectionQueue.includes(query.status) ? query.status : null;
  const { month, year, week } = overviewDates(cutoff);
  const rows = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) => {
    const source = (() => {
      if (isKpi(key)) return kpiRecords(tx, p, key, cutoff, ctx.tenant.timezone, status);
      switch (key) {
        case "trend":
          return tx`SELECT id, label, unit, day, owner, status AS detail, amount,
            '/finance/collections/' || id AS href FROM (${collectionRecords(tx, p, cutoff, year, confirmed)}) b`;
        case "categories":
          return tx`SELECT id, label, unit, day, owner, category AS detail, amount, '/finance/collections/' || id AS href
            FROM (${categoryRecords(tx, p, cutoff, month)}) c`;
        case "submissions":
          return tx`SELECT unit_id AS id, coalesce(label, unit) AS label, unit, day, owner,
            coalesce(status, 'No submission') AS detail, NULL::bigint AS amount, '/finance/collections/' || id AS href
            FROM (${outstationSubmissions(tx, p, cutoff, week)}) s`;
        case "structure":
          return tx`SELECT id, name AS label, code AS unit, NULL AS day, NULL AS owner, kind AS detail, NULL::bigint AS amount,
            '/registration/organisation' AS href FROM (${visibleUnits(tx, p)}) o`;
        case "funds":
          return tx`SELECT id, name AS label, unit, NULL AS day, NULL AS owner, restriction AS detail, NULL::bigint AS amount,
            '/registration/financial-structure?tab=funds' AS href FROM (${visibleFunds(tx, p)}) f`;
        case "roles":
          return tx`SELECT id, name AS label, coalesce(unit, fe, 'Whole diocese') AS unit, NULL AS day, NULL AS owner,
            NULL AS detail, NULL::bigint AS amount, NULL AS href FROM (${ownRoles(tx, p.userId)}) r`;
        case "activity":
          return tx`SELECT id, action AS label, NULL AS unit, occurred_at AS day, NULL AS owner, outcome AS detail,
            NULL::bigint AS amount, NULL AS href FROM (${ownActivity(tx, p.userId)}) a`;
      }
    })();
    return tx<RecordRow[]>`
      SELECT id, label, unit, day, owner, detail, amount::text, href,
             count(*) OVER ()::int AS total, sum(amount) OVER ()::text AS sum
        FROM (${source}) records
       ORDER BY day DESC NULLS LAST, label, id, detail
       LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
  });
  const href = overviewRecordsHref(view, cutoff) + (status ? `&status=${status}` : "") + (from ? `&from=${from}` : "");
  const hasAmount = (isKpi(view) && kpiMetrics[view].value === "amount") || ["trend", "categories", "collection-queue"].includes(view);
  return (
    <Card title={report.title} actions={<Link className={btnMint} href={backHref}>{backLabel}</Link>}>
      {rows[0] && <p className="mb-3 text-sm">{rows[0].total} {rows[0].total === 1 ? "record" : "records"}{hasAmount && ` · Total KES ${money(rows[0].sum ?? "0")}`}</p>}
      <Table head={["Record", "Unit or books", "Date", "Owner", "Details", ...(hasAmount ? ["Amount"] : [])]}
        empty="There are no matching records in your scope.">
        {rows.map((r) => <tr key={`${r.id}-${r.detail ?? ""}`}>
          <Td>{r.href ? <Link className="font-bold text-ocean underline" href={r.href}>{r.label}</Link> : r.label}</Td>
          <Td>{r.unit ?? "—"}</Td>
          <Td>{r.day ? view === "activity" ? fmtDateTime(r.day, ctx.tenant.timezone) : fmtDate(r.day) : "—"}</Td>
          <Td>{r.owner ?? "—"}</Td>
          <Td>{r.detail && (BATCH_STATUS[r.detail]?.label ?? r.detail)}</Td>
          {hasAmount && <Td>{r.amount == null ? "—" : money(r.amount)}</Td>}
        </tr>)}
      </Table>
      {(page > 1 || (rows[0]?.total ?? 0) > page * pageSize) && <nav aria-label="Pages" className="mt-4 flex gap-3">
        {page > 1 && <Link className={btnMint} href={`${href}&page=${page - 1}`}>Previous</Link>}
        {(rows[0]?.total ?? 0) > page * pageSize && <Link className={btnMint} href={`${href}&page=${page + 1}`}>Next</Link>}
      </nav>}
    </Card>
  );
}
