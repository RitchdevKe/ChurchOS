import Link from "next/link";
import { AlertTriangle, ArrowUpRight, Building2, CircleAlert, ClipboardCheck, HandCoins, Info, Landmark, Wallet } from "lucide-react";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { scopeFor } from "@/lib/rbac/authz";
import { Badge, Card, Table, Td, fmtDateTime } from "@/components/ui";
import { Donut, GroupedBars } from "@/components/dashboard/Charts";
import { kes } from "@/lib/format";
import { hiddenWidgets } from "@/lib/widgets";

/*
 * Dashboard > Overview.
 * REAL data: structure counts, fund mix, submission points, roles, activity
 * (all limited to the user's scope).
 * SAMPLE data: collections, remittances, approvals and priority actions,
 * clearly badged, until Phase 2 (collections and accounting) is built.
 */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const SAMPLE_COLLECTED = [1.52, 1.38, 1.61, 1.94, 1.47, 1.55, 1.42, 1.66, 1.58, 1.71, 1.63, 1.84].map((m) => m * 1_000_000);
const SAMPLE_REMIT_SHARE = [0.21, 0.19, 0.2, 0.22, 0.18, 0.2, 0.21, 0.19, 0.2, 0.22, 0.2, 0.12];
const SAMPLE_CATEGORIES = [
  { label: "Sunday offertory", value: 742_000 },
  { label: "Tithe", value: 486_000 },
  { label: "Thanksgiving", value: 268_000 },
  { label: "Development / building", value: 214_000 },
  { label: "Special collections", value: 130_000 },
];

function SampleBadge() {
  return <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-800">Sample</span>;
}

function Kpi({ label, value, unit, icon, bar, sample, children }: {
  label: string; value: React.ReactNode; unit?: string; icon: React.ReactNode; bar: string; sample?: boolean; children?: React.ReactNode;
}) {
  return (
    <div className="relative overflow-hidden rounded-2xl border border-ice-200 bg-white p-5 shadow-sm">
      <div className="absolute inset-x-0 top-0 h-1.5" style={{ background: bar }} />
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-[11px] font-extrabold uppercase tracking-wider text-ink/60">{label}{sample && <SampleBadge />}</div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="text-3xl font-black tabular-nums text-ocean">{value}</span>
            {unit && <span className="text-sm font-semibold text-ink/50">{unit}</span>}
          </div>
        </div>
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-ice text-ocean">{icon}</span>
      </div>
      <div className="mt-3">{children}</div>
    </div>
  );
}

const Chip = ({ children, tone = "ocean" }: { children: React.ReactNode; tone?: "ocean" | "mint" | "red" }) => (
  <span className={`rounded-md px-2 py-0.5 text-xs font-bold ${tone === "mint" ? "bg-mint/20 text-ocean-900" : tone === "red" ? "bg-red-50 text-red-700" : "bg-ocean/10 text-ocean"}`}>{children}</span>
);

function Progress({ value, colour = "#1FA37F" }: { value: number; colour?: string }) {
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-ice" role="presentation">
      <div className="h-full rounded-full" style={{ width: `${Math.max(2, Math.min(100, value))}%`, background: colour }} />
    </div>
  );
}

export default async function OverviewSection() {
  const ctx = await requireContext();
  const p = ctx.principal;
  const scope = scopeFor(p, "dashboard.dashboard.view");
  const ids = scope === "all" ? null : [...scope];
  const tenantWide = scope === "all";

  const data = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const counts = await tx<{ kind: string; n: number }[]>`
      SELECT kind, count(*)::int AS n FROM org_units
       WHERE status = 'active' AND (${ids}::uuid[] IS NULL OR id = ANY(${ids}::uuid[]))
       GROUP BY kind`;
    // Only books that keep records for units in scope (never a diocese-wide count).
    const scopedFe = tx`
      SELECT DISTINCT m.financial_entity_id AS id FROM org_unit_financial_entities m
       WHERE m.valid_from <= current_date AND (m.valid_to IS NULL OR m.valid_to > current_date)
         AND (${ids}::uuid[] IS NULL OR m.org_unit_id = ANY(${ids}::uuid[]))`;
    const funds = await tx<{ restriction: string; n: number }[]>`
      SELECT restriction, count(*)::int AS n FROM funds
       WHERE status = 'active' AND financial_entity_id IN (${scopedFe}) GROUP BY restriction`;
    const [fe] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM financial_entities WHERE status = 'active' AND id IN (${scopedFe})`;
    const points = await tx<{ name: string; parish: string | null }[]>`
      SELECT o.name, pa.name AS parish
        FROM org_units o
        LEFT JOIN org_unit_relationships r ON r.child_id = o.id AND r.valid_from <= current_date AND (r.valid_to IS NULL OR r.valid_to > current_date)
        LEFT JOIN org_units pa ON pa.id = r.parent_id
       WHERE o.kind = 'outstation' AND o.status = 'active' AND (${ids}::uuid[] IS NULL OR o.id = ANY(${ids}::uuid[]))
       ORDER BY pa.name, o.name LIMIT 8`;
    const roles = await tx<{ name: string; scope_type: string; unit: string | null; fe: string | null }[]>`
      SELECT r.name, ra.scope_type, ou.name AS unit, f.name AS fe
        FROM role_assignments ra JOIN roles r ON r.id = ra.role_id
        LEFT JOIN org_units ou ON ou.id = ra.scope_org_unit_id
        LEFT JOIN financial_entities f ON f.id = ra.scope_financial_entity_id
       WHERE ra.user_id = ${ctx.user.id} AND ra.valid_from <= now() AND (ra.valid_to IS NULL OR ra.valid_to > now())
       ORDER BY r.name`;
    const recent = await tx<{ occurred_at: Date; action: string; outcome: string }[]>`
      SELECT occurred_at, action, outcome FROM audit_events WHERE actor_user_id = ${ctx.user.id} ORDER BY id DESC LIMIT 5`;
    const hidden = await hiddenWidgets(tx, ctx.user.id);
    return { hidden, counts: Object.fromEntries(counts.map((c) => [c.kind, c.n])) as Record<string, number>,
      funds: Object.fromEntries(funds.map((f) => [f.restriction, f.n])) as Record<string, number>, fe: fe.n, points, roles, recent };
  });

  const L = ctx.tenant.labels;
  const monthIdx = Number(new Intl.DateTimeFormat("en-GB", { timeZone: ctx.tenant.timezone, month: "numeric" }).format(new Date())) - 1;
  const bars = MONTHS.slice(0, monthIdx + 1).map((m, i) => ({
    label: m, values: [SAMPLE_COLLECTED[i], Math.round(SAMPLE_COLLECTED[i] * SAMPLE_REMIT_SHARE[i])],
  }));
  const thisMonth = SAMPLE_COLLECTED[monthIdx];
  const lastMonth = SAMPLE_COLLECTED[(monthIdx + 11) % 12];
  const fundTotal = (data.funds.unrestricted ?? 0) + (data.funds.designated ?? 0) + (data.funds.restricted ?? 0);
  // Sample weekly submission state for the real submission points in scope.
  const states = ["verified", "submitted", "verified", "pending", "verified", "returned", "submitted", "verified"] as const;
  const asOf = fmtDateTime(new Date(), ctx.tenant.timezone);
  // Widget visibility per role (Settings > Widgets). Display only; data stays scoped by permissions.
  const show = (code: string) => !data.hidden.has(code);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-black text-ocean">Welcome, {ctx.user.displayName.split(" ")[0]}</h2>
          <p className="mt-0.5 text-sm text-ink/60">
            <span className="font-semibold text-ocean">{tenantWide ? "Whole diocese" : "Your assigned units"}</span> · as of {asOf}
          </p>
        </div>
        <Link href="/reports/financial" className="inline-flex items-center gap-1.5 rounded-xl bg-ocean px-4 py-2 text-sm font-bold text-white hover:bg-ocean-700">
          Open reports <ArrowUpRight className="h-4 w-4" />
        </Link>
      </div>

      <div role="note" className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
        <Info className="mt-0.5 h-4 w-4 shrink-0" />
        <span>Panels marked <strong>Sample</strong> show illustrative figures until collections and accounting go live in Phase 2. Structure, funds, roles and activity are live.</span>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {show("kpi-structure") && <Kpi label={L.parish_plural ?? "Parishes"} value={data.counts.parish ?? 0} icon={<Building2 className="h-5 w-5" />} bar="#174A7C">
          <div className="flex flex-wrap gap-1.5">
            <Chip>{L.outstation_plural ?? "Outstations"}: {data.counts.outstation ?? 0}</Chip>
            <Chip>{L.deanery_plural ?? "Deaneries"}: {data.counts.deanery ?? 0}</Chip>
          </div>
        </Kpi>}
        {show("kpi-collections") && <Kpi label="Collections this month" value={kes(thisMonth)} unit="KES" icon={<HandCoins className="h-5 w-5" />} bar="#2FD3A0" sample>
          <div className="flex items-center gap-3">
            <Progress value={(thisMonth / Math.max(thisMonth, lastMonth * 1.1)) * 100} />
            <span className="whitespace-nowrap text-xs font-semibold text-ink/60">{thisMonth >= lastMonth ? "+" : ""}{(((thisMonth - lastMonth) / lastMonth) * 100).toFixed(0)}% vs last month</span>
          </div>
        </Kpi>}
        {show("kpi-remittances") && <Kpi label="Remittances due" value={kes(368_000)} unit="KES" icon={<Landmark className="h-5 w-5" />} bar="#C98A1E" sample>
          <div className="flex flex-wrap gap-1.5"><Chip>3 parishes</Chip><Chip tone="red">1 overdue</Chip></div>
        </Kpi>}
        {show("kpi-awaiting") && <Kpi label="Awaiting action" value={7} icon={<ClipboardCheck className="h-5 w-5" />} bar="#2F72B8" sample>
          <div className="flex flex-wrap gap-1.5"><Chip>Verify: 4</Chip><Chip>Approve: 2</Chip><Chip>Post: 1</Chip></div>
        </Kpi>}
      </div>

      <div className="grid gap-5 xl:grid-cols-3">
        {show("chart-collections") && (<Card title="Collections vs remitted" className="xl:col-span-2" actions={<SampleBadge />}>
          <GroupedBars data={bars} series={["Collected (KES)", "Remitted to diocese (KES)"]} />
        </Card>)}
        {show("chart-categories") && (<Card title="Collections by category" actions={<SampleBadge />}>
          <Donut data={SAMPLE_CATEGORIES} centreLabel="This month" />
          <p className="mt-3 text-xs text-ink/50">Restricted and special collections keep their purpose and are not subject to general allocation.</p>
        </Card>)}
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        {show("submissions") && (<Card title="Submission status this week" actions={<SampleBadge />}>
          {data.points.length === 0 ? <p className="text-sm text-ink/60">No submission points in your scope.</p> : (
            <ul className="space-y-2.5">
              {data.points.map((pt, i) => {
                const st = states[i % states.length];
                const tone = st === "verified" ? "mint" : st === "returned" ? "red" : "ocean";
                return (
                  <li key={pt.name} className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-ink">{pt.name}</div>
                      <div className="truncate text-xs text-ink/50">{pt.parish}</div>
                    </div>
                    <Chip tone={tone}>{st}</Chip>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>)}

        {show("fund-mix") && (<Card title="Fund mix" actions={<Badge tone="mint">Live</Badge>}>
          <p className="mb-3 text-xs text-ink/60">{fundTotal} funds across {data.fe} set{data.fe === 1 ? "" : "s"} of books in your scope.</p>
          <div className="space-y-3">
            {([["Unrestricted", "unrestricted", "#2F72B8"], ["Designated", "designated", "#1FA37F"], ["Restricted", "restricted", "#C98A1E"]] as const).map(([lab, key, c]) => (
              <div key={key}>
                <div className="mb-1 flex justify-between text-sm"><span className="font-semibold text-ink/80">{lab}</span>
                  <span className="font-mono text-xs tabular-nums">{data.funds[key] ?? 0} <span className="text-ink/50">({fundTotal ? Math.round(((data.funds[key] ?? 0) / fundTotal) * 100) : 0}%)</span></span></div>
                <Progress value={fundTotal ? ((data.funds[key] ?? 0) / fundTotal) * 100 : 0} colour={c} />
              </div>
            ))}
          </div>
          <Link href="/registration/financial-structure?tab=funds" className="mt-4 inline-flex items-center gap-1 text-sm font-bold text-ocean hover:underline">Fund registry <ArrowUpRight className="h-3.5 w-3.5" /></Link>
        </Card>)}

        {show("priority-actions") && (<Card title="Priority actions" actions={<SampleBadge />}>
          <ul className="space-y-2.5">
            {[
              { level: "Critical", icon: <CircleAlert className="h-3.5 w-3.5" />, cls: "border-red-200 bg-red-50 text-red-700", who: "Parish finance", text: "Remittance overdue 21 days: KES 94,500" },
              { level: "High", icon: <AlertTriangle className="h-3.5 w-3.5" />, cls: "border-amber-200 bg-amber-50 text-amber-800", who: "Parish finance", text: "Collection batch returned for correction" },
              { level: "High", icon: <AlertTriangle className="h-3.5 w-3.5" />, cls: "border-amber-200 bg-amber-50 text-amber-800", who: "Diocesan finance", text: "Confirm receipt of 2 remittances" },
              { level: "Medium", icon: <Wallet className="h-3.5 w-3.5" />, cls: "border-ocean/20 bg-ocean/5 text-ocean", who: "Accountant", text: "Bank reconciliation for November" },
            ].map((a, i) => (
              <li key={i} className="rounded-xl border border-ice-200 bg-ice-50 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-extrabold uppercase ${a.cls}`}>{a.icon}{a.level}</span>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-ink/40">{a.who}</span>
                </div>
                <p className="mt-1.5 text-sm font-semibold text-ink">{a.text}</p>
              </li>
            ))}
          </ul>
        </Card>)}
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        {show("my-roles") && (<Card title="Your roles and scope" actions={<Badge tone="mint">Live</Badge>}>
          <Table head={["Role", "Scope"]} empty="No roles assigned. Ask your diocesan administrator.">
            {data.roles.map((r, i) => (
              <tr key={i}>
                <Td className="font-semibold text-ocean">{r.name}</Td>
                <Td>{r.scope_type === "tenant" ? <Badge tone="mint">Whole diocese</Badge> : <Badge>{r.unit ?? r.fe}</Badge>}</Td>
              </tr>
            ))}
          </Table>
          <p className="mt-3 text-xs text-ink/60">Seeing a unit does not mean you can edit or approve there. Each action is a separate permission.</p>
        </Card>)}
        {show("my-activity") && (<Card title="Your recent activity" actions={<Badge tone="mint">Live</Badge>}>
          <Table head={["When", "Action", "Outcome"]}>
            {data.recent.map((e, i) => (
              <tr key={i}>
                <Td className="whitespace-nowrap text-xs">{fmtDateTime(e.occurred_at, ctx.tenant.timezone)}</Td>
                <Td className="font-mono text-xs">{e.action}</Td>
                <Td><Badge tone={e.outcome === "success" ? "mint" : "amber"}>{e.outcome}</Badge></Td>
              </tr>
            ))}
          </Table>
        </Card>)}
      </div>
    </div>
  );
}
