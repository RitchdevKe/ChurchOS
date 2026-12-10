import Link from "next/link";
import { Download, ShieldCheck, ShieldAlert } from "lucide-react";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { audit } from "@/lib/audit/log";
import { queryAudit, type AuditFilters } from "@/lib/settings/audit-query";
import { Badge, Card, NoAccess, Table, Td, btnGhost, fmtDateTime, inputCls, labelCls } from "@/components/ui";

const PAGE = 50;
const AREAS = [
  { v: "auth.", l: "Sign-in & MFA" }, { v: "settings.", l: "Settings" }, { v: "settings.access", l: "Role assignments" },
  { v: "settings.role", l: "Role permissions" }, { v: "settings.policy", l: "Rules & rates" }, { v: "registration.", l: "Registration" },
  { v: "finance.", l: "Finance" }, { v: "accounting.", l: "Accounting" }, { v: "expenditure.", l: "Expenditure" }, { v: "welfare.", l: "Welfare" },
];

export default async function AuditSection({ filters, page, through }: { filters: AuditFilters; page: number; through: string | null }) {
  const ctx = await requireContext();
  if (!can(ctx.principal, "settings.audit.view")) return <NoAccess />;
  const canExport = can(ctx.principal, "settings.audit.export");
  const { events, chain, users, anchor } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    // Keep the result set stable as audit reads and other activities append events.
    const [latest] = await tx<{ id: string }[]>`SELECT coalesce(max(id), 0)::text AS id FROM audit_events`;
    const anchor = through ?? latest.id;
    // Viewing the audit trail is itself a sensitive read.
    await audit(tx, { action: "settings.audit.view", entityType: "audit_events", actorUserId: ctx.user.id, details: { filters, page } });
    const [chain] = await tx<{ checked: string; broken_id: string | null }[]>`SELECT * FROM verify_audit_chain()`;
    const events = await queryAudit(tx, filters, ctx.tenant.timezone, PAGE + 1, (page - 1) * PAGE, anchor);
    const users = await tx<{ id: string; display_name: string }[]>`SELECT id, display_name FROM users ORDER BY display_name`;
    return { events, chain, users, anchor };
  });
  const more = page < 10_000 && events.length > PAGE;
  const qs = (p: number) => {
    const u = new URLSearchParams({ tab: "trail", ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)) as Record<string, string> });
    u.set("through", anchor);
    if (p > 1) u.set("page", String(p));
    return `?${u}`;
  };
  const exportQs = new URLSearchParams(Object.fromEntries(Object.entries(filters).filter(([, v]) => v)) as Record<string, string>);

  exportQs.set("through", anchor);

  return (
    <div className="space-y-5">
      <div className={`flex flex-wrap items-center gap-3 rounded-2xl border-2 p-4 text-sm ${chain.broken_id ? "border-red-200 bg-red-50 text-red-900" : "border-mint/60 bg-white text-ocean-900"}`}>
        {chain.broken_id ? <ShieldAlert className="h-5 w-5" /> : <ShieldCheck className="h-5 w-5 text-mint-600" />}
        <span className="font-semibold">{chain.broken_id
          ? `Tamper check failed: the chain breaks at event #${chain.broken_id}. Report this to the diocesan administrator and auditor.`
          : `Tamper check passed: all ${chain.checked} events verified. Events cannot be edited or deleted.`}</span>
        {canExport && <a href={`/api/audit/export?${exportQs}`} className={`${btnGhost} ml-auto`}><Download className="h-4 w-4" />Export CSV</a>}
      </div>

      <Card>
        <form className="flex flex-wrap items-end gap-3" role="search">
          <input type="hidden" name="tab" value="trail" />
          <div>
            <label className={labelCls} htmlFor="action">Area</label>
            <select id="action" name="action" defaultValue={filters.action ?? ""} className={inputCls}>
              <option value="">Everything</option>
              {AREAS.map((a) => <option key={a.v} value={a.v}>{a.l}</option>)}
            </select>
          </div>
          <div className="min-w-[180px]">
            <label className={labelCls} htmlFor="actor">Who</label>
            <select id="actor" name="actor" defaultValue={filters.actor ?? ""} className={inputCls}>
              <option value="">Anyone</option>
              {users.map((u) => <option key={u.id} value={u.id}>{u.display_name}</option>)}
            </select>
          </div>
          <div>
            <label className={labelCls} htmlFor="outcome">Outcome</label>
            <select id="outcome" name="outcome" defaultValue={filters.outcome ?? ""} className={inputCls}>
              <option value="">Any</option><option value="success">Success</option><option value="failure">Failure</option><option value="denied">Denied</option>
            </select>
          </div>
          <div><label className={labelCls} htmlFor="from">From</label><input id="from" name="from" type="date" defaultValue={filters.from} className={inputCls} /></div>
          <div><label className={labelCls} htmlFor="to">To</label><input id="to" name="to" type="date" defaultValue={filters.to} className={inputCls} /></div>
          <button type="submit" className="rounded-lg bg-ocean px-4 py-2 text-sm font-bold text-white hover:bg-ocean-700">Apply</button>
          <Link href="?tab=trail" className="px-2 py-2 text-sm font-bold text-ocean hover:underline">Clear</Link>
        </form>
      </Card>

      <Card>
        <Table head={["#", "When", "Who", "Action", "Record", "Outcome", "Details"]} empty="No events match these filters.">
          {events.slice(0, PAGE).map((e) => (
            <tr key={e.id}>
              <Td className="tabular-nums text-ink/50">{e.id}</Td>
              <Td className="whitespace-nowrap text-xs">{fmtDateTime(e.occurred_at, ctx.tenant.timezone)}</Td>
              <Td>{e.actor ?? "system"}</Td>
              <Td className="font-mono text-xs">{e.action}</Td>
              <Td className="text-xs text-ink/70">{e.entity_type}</Td>
              <Td><Badge tone={e.outcome === "success" ? "mint" : "amber"}>{e.outcome}</Badge></Td>
              <Td className="max-w-md">
                <details><summary className="cursor-pointer truncate font-mono text-[11px] text-ink/60">{JSON.stringify(e.details).slice(0, 90)}</summary>
                  <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-ice p-2 font-mono text-[11px] text-ink/80">{JSON.stringify(e.details, null, 2)}</pre>
                </details>
              </Td>
            </tr>
          ))}
        </Table>
        <div className="mt-3 flex items-center justify-between text-sm">
          <span className="text-ink/60">Page {page}</span>
          <div className="flex gap-2">
            {page > 1 && <Link href={qs(page - 1)} className={btnGhost}>Newer</Link>}
            {more && <Link href={qs(page + 1)} className={btnGhost}>Older</Link>}
          </div>
        </div>
      </Card>
    </div>
  );
}
