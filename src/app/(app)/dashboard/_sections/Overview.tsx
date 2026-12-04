import Link from "next/link";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { scopeFor } from "@/lib/rbac/authz";
import { Badge, Card, Stat, Table, Td, fmtDateTime } from "@/components/ui";


export default async function OverviewSection() {
  const ctx = await requireContext();
  const p = ctx.principal;
  const scope = scopeFor(p, "registration.org_unit.view");
  const dashScope = scopeFor(p, "dashboard.dashboard.view");
  const effective = scope === "all" ? "all" : dashScope === "all" ? "all" : new Set([...(scope as Set<string>), ...(dashScope as Set<string>)]);
  const ids = effective === "all" ? null : [...effective];

  const data = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const counts = await tx<{ kind: string; n: number }[]>`
      SELECT kind, count(*)::int AS n FROM org_units
       WHERE status = 'active' AND (${ids}::uuid[] IS NULL OR id = ANY(${ids}::uuid[]))
       GROUP BY kind`;
    // Only books that keep records for units in the user's scope (never a diocese-wide count).
    const scopedFe = tx`
      SELECT DISTINCT m.financial_entity_id AS id FROM org_unit_financial_entities m
       WHERE m.valid_from <= current_date AND (m.valid_to IS NULL OR m.valid_to > current_date)
         AND (${ids}::uuid[] IS NULL OR m.org_unit_id = ANY(${ids}::uuid[]))`;
    const [fe] = await tx<{ n: number }[]>`
      SELECT count(*)::int AS n FROM financial_entities WHERE status = 'active' AND id IN (${scopedFe})`;
    const [funds] = await tx<{ n: number; restricted: number }[]>`
      SELECT count(*)::int AS n, count(*) FILTER (WHERE restriction <> 'unrestricted')::int AS restricted
        FROM funds WHERE status = 'active' AND financial_entity_id IN (${scopedFe})`;
    const roles = await tx<{ name: string; scope_type: string; unit: string | null; fe: string | null; delegated: boolean }[]>`
      SELECT r.name, ra.scope_type, ou.name AS unit, f.name AS fe, false AS delegated
        FROM role_assignments ra JOIN roles r ON r.id = ra.role_id
        LEFT JOIN org_units ou ON ou.id = ra.scope_org_unit_id
        LEFT JOIN financial_entities f ON f.id = ra.scope_financial_entity_id
       WHERE ra.user_id = ${ctx.user.id} AND ra.valid_from <= now() AND (ra.valid_to IS NULL OR ra.valid_to > now())
      ORDER BY r.name`;
    const recent = await tx<{ occurred_at: Date; action: string; outcome: string }[]>`
      SELECT occurred_at, action, outcome FROM audit_events WHERE actor_user_id = ${ctx.user.id}
       ORDER BY id DESC LIMIT 5`;
    return { counts: Object.fromEntries(counts.map((c) => [c.kind, c.n])), fe: fe.n, funds, roles, recent };
  });

  const L = ctx.tenant.labels;
  return (
    <>
      <div className="mb-5">
        <h2 className="text-lg font-extrabold text-ocean">Welcome, {ctx.user.displayName.split(" ")[0]}</h2>
        <p className="text-sm text-ink/70">Overview for your authorised scope. Finance KPIs (collections, remittances, budgets) arrive in Phase 2.</p>
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label={L.deanery_plural ?? "Deaneries"} value={data.counts.deanery ?? 0} />
        <Stat label={L.parish_plural ?? "Parishes"} value={data.counts.parish ?? 0} />
        <Stat label={L.outstation_plural ?? "Outstations"} value={data.counts.outstation ?? 0} />
        <Stat label="Financial entities" value={data.fe} hint={`${data.funds.n} funds, ${data.funds.restricted} restricted/designated`} />
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <Card title="Your roles and scope">
          <Table head={["Role", "Scope"]} empty="No roles assigned. Ask your diocesan administrator.">
            {data.roles.map((r, i) => (
              <tr key={i}>
                <Td className="font-semibold text-ocean">{r.name}</Td>
                <Td>{r.scope_type === "tenant" ? <Badge tone="mint">Whole diocese</Badge> : <Badge>{r.unit ?? r.fe}</Badge>}</Td>
              </tr>
            ))}
          </Table>
          <p className="mt-3 text-xs text-ink/60">Seeing a unit does not mean you can edit or approve there. Each action is a separate permission.</p>
        </Card>

        <Card title="Coming next: Phase 2">
          <ul className="space-y-2 text-sm">
            {["Outstation collection capture (works offline)", "Parish verification and consolidation",
              "Versioned allocation rules and remittances", "General ledger, journals and cash/bank",
              "Collection-to-accounting traceability"].map((t) => (
              <li key={t} className="flex items-start gap-2"><span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-mint" />{t}</li>
            ))}
          </ul>
        </Card>

        <Card title="Your recent activity" className="lg:col-span-2">
          <Table head={["When", "Action", "Outcome"]}>
            {data.recent.map((e, i) => (
              <tr key={i}>
                <Td>{fmtDateTime(e.occurred_at, ctx.tenant.timezone)}</Td>
                <Td className="font-mono text-xs">{e.action}</Td>
                <Td><Badge tone={e.outcome === "success" ? "mint" : "amber"}>{e.outcome}</Badge></Td>
              </tr>
            ))}
          </Table>
          <Link href="/settings/audit" className="mt-3 inline-block text-sm font-bold text-ocean hover:underline">Open audit trail</Link>
        </Card>
      </div>
    </>
  );
}
