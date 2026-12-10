import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { todayIn } from "@/lib/fleet/queries";
import { money } from "@/lib/accounting/catalog";
import { dashboardView, overviewRecordsHref } from "@/lib/dashboard-overview";
import { kpiMetrics, kpiTabs, kpiTotals, type KpiGroup } from "@/lib/dashboard-kpis";
import { Card, NoAccess, fmtDate } from "@/components/ui";

export default async function Kpis({ group, navigation }: { group: KpiGroup; navigation?: React.ReactNode }) {
  const ctx = await requireContext();
  if (!can(ctx.principal, dashboardView)) return <NoAccess />;
  const today = todayIn(ctx.tenant.timezone);
  const items = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) =>
    kpiTotals(tx, ctx.principal, group, today, ctx.tenant.timezone));
  return (
    <div className="space-y-5">
      <Card title={group === "financial" ? "Financial KPIs" : "Operational KPIs"}
        actions={<span className="text-xs font-semibold text-ink/70">As of {fmtDate(today)}</span>}>
        {items.length ? (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {items.map(({ key, count, amount }) => {
              const metric = kpiMetrics[key];
              return (
                <Link key={key} href={`${overviewRecordsHref(key, today)}&from=${kpiTabs[group]}`}
                  className="flex flex-col rounded-xl border border-ice-200 bg-ice/30 p-4 hover:border-ocean/40 hover:bg-ice/60">
                  <span className="text-xs font-extrabold uppercase tracking-wider text-ink/70">{metric.title}</span>
                  <span className="mt-2 text-2xl font-black tabular-nums text-ocean">
                    {metric.value === "amount" ? `KES ${money(amount)}` : count.toLocaleString("en-KE")}
                  </span>
                  <span className="mb-3 mt-2 text-sm text-ink/70">{metric.description}</span>
                  <span className="mt-auto inline-flex items-center gap-1 text-xs font-bold text-ocean">
                    View records <ArrowUpRight aria-hidden className="h-3.5 w-3.5" />
                  </span>
                </Link>
              );
            })}
          </div>
        ) : <p className="text-sm text-ink/70">No KPI records are available for your permissions.</p>}
      </Card>
      <div className="[&>nav]:mb-0">{navigation}</div>
    </div>
  );
}
