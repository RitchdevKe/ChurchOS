import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ArrowUpRight } from "lucide-react";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can, scopeFor } from "@/lib/rbac/authz";
import { audit } from "@/lib/audit/log";
import { KINDS, tableLabel } from "@/lib/registry/catalog";
import { auditFor, linkCounts, listRegistrations, recordChanges, registrationEvents } from "@/lib/registry/queries";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, Table, Td, btnMint, fmtDateTime } from "@/components/ui";
import { Select } from "../../../fleet/_sections/fields";
import { ChangeSummary } from "../../_sections/ChangeSummary";
import { changeRegistration } from "../../registry-actions";

export const metadata = { title: "Registered record · Registration" };

const base = "/registration/registry";
const tabs = { overview: "Overview", history: "History", audit: "Audit trail" };
const eventLabels: Record<string, string> = {
  registered: "Registered", owner_changed: "Owner changed", steward_changed: "Steward changed", archived: "Archived", restored: "Restored",
};
const commonLinkColumns = new Set(["vehicle_id", "person_id", "org_unit_id", "financial_entity_id", "fund_id", "driver_id", "property_id", "institution_id"]);

export default async function Page({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }>;
}) {
  const [{ id }, { tab }] = await Promise.all([params, searchParams]);
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const view = tab === "history" || tab === "audit" ? tab : "overview";
  const ctx = await requireContext();
  const p = ctx.principal;
  const tz = ctx.tenant.timezone;
  const data = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const [exists] = await tx`SELECT 1 FROM registrations WHERE id = ${id}`;
    if (!exists) return null;
    const [r] = await listRegistrations(tx, p, { id });
    if (!r) return { r: null } as const;
    if (r.name === null) return { r, restricted: true } as const;
    const def = KINDS[r.kind];
    const [events, links, changes, trail] = await Promise.all([
      view === "history" ? registrationEvents(tx, id) : [],
      view === "overview" ? linkCounts(tx, r.kind, r.record_id) : [],
      view === "history" ? recordChanges(tx, def.table, r.record_id) : [],
      view === "audit" ? auditFor(tx, r.record_id) : [],
    ]);
    if (["person", "user", "driver"].includes(r.kind)) {
      await audit(tx, { action: "registration.registry.view_record", entityType: r.kind, entityId: r.record_id, actorUserId: ctx.user.id,
        details: { number: r.number } });
    }
    let units: { id: string; name: string }[] = [];
    let stewards: { id: string; name: string }[] = [];
    if (view === "overview" && can(p, "registration.registry.approve", { orgUnitId: r.owner_org_unit_id })) {
      const scope = scopeFor(p, "registration.registry.approve");
      const ids = scope === "all" ? null : [...scope];
      [units, stewards] = await Promise.all([
        tx<{ id: string; name: string }[]>`
          SELECT id, name FROM org_units WHERE status = 'active' AND (${ids}::uuid[] IS NULL OR id = ANY(${ids}::uuid[])) ORDER BY name`,
        tx<{ id: string; name: string }[]>`SELECT id, display_name AS name FROM users WHERE status = 'active' ORDER BY display_name`,
      ]);
    }
    let source = def.href(r.record_id);
    if (r.kind === "institution") {
      const [institution] = await tx<{ kind: string }[]>`SELECT kind FROM institutions WHERE id = ${r.record_id}`;
      if (institution?.kind === "school") source = `/assets/schools/${r.record_id}`;
      if (institution?.kind === "health") source = `/assets/health/${r.record_id}`;
    }
    return { r, restricted: false, events, links, changes, trail, units, stewards, source } as const;
  });
  if (!data) notFound();
  if (!data.r) return <NoAccess />;
  const { r } = data;
  const def = KINDS[r.kind];

  return (
    <div className="space-y-5">
      <header className="rounded-2xl border border-ice-200 bg-white p-5 shadow-sm">
        <Link href={base} className="inline-flex items-center gap-1.5 text-sm font-bold text-ocean hover:underline">
          <ArrowLeft aria-hidden className="h-4 w-4" /> Back to Registry
        </Link>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="break-words text-2xl font-black text-ocean">{r.name ?? "Restricted record"}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs text-ink/70">{r.number}</span>
              <Badge>{def.label}</Badge>
              {r.status !== "active" && <Badge tone="amber">Archived</Badge>}
            </div>
          </div>
          {!data.restricted && <Link href={data.source} className={btnMint}>
            Open in module <ArrowUpRight aria-hidden className="h-4 w-4" />
          </Link>}
        </div>
      </header>
      {data.restricted ? (
        <Card><p className="text-sm text-ink/70">This record is owned by {r.owner}. Its details and history are restricted to authorised roles.</p></Card>
      ) : (
        <>
          <nav aria-label="Record views" className="flex flex-wrap gap-1 rounded-xl border border-ice-200 bg-white p-1.5">
            {Object.entries(tabs).map(([key, label]) => (
              <Link key={key} href={`${base}/${id}${key === "overview" ? "" : `?tab=${key}`}`}
                aria-current={key === view ? "page" : undefined}
                className={`rounded-lg px-3 py-2 text-sm font-bold ${key === view ? "bg-ocean text-white" : "text-ocean hover:bg-ice"}`}>
                {label}
              </Link>
            ))}
          </nav>

          {view === "overview" && (
            <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
              <Card title="Ownership">
                <dl className="grid grid-cols-[7rem_1fr] gap-y-3 text-sm">
                  <dt className="text-ink/70">Owning unit</dt><dd className="font-semibold">{r.owner}</dd>
                  <dt className="text-ink/70">Steward</dt><dd>{r.steward ?? <Badge tone="amber">Unassigned</Badge>}</dd>
                  <dt className="text-ink/70">Registered</dt>
                  <dd>{fmtDateTime(r.registered_at, tz)}<div className="text-xs text-ink/60">by {r.registered_by_name ?? "system"}</div></dd>
                </dl>
                {data.units.length > 0 && (
                  <details className="mt-4 border-t border-ice-200 pt-4">
                    <summary className="cursor-pointer text-sm font-bold text-ocean">Change owner or steward</summary>
                    <ActionForm action={changeRegistration.bind(null, id)} submitLabel="Save change" className="mt-4 space-y-3">
                      <Select label="Owning unit" name="ownerId" id="rg-owner" defaultValue={r.owner_org_unit_id}
                        options={data.units.map((u) => ({ value: u.id, label: u.name }))} />
                      <Select label="Steward" name="stewardId" id="rg-steward" defaultValue={r.steward_user_id} placeholder="No steward"
                        options={data.stewards.map((u) => ({ value: u.id, label: u.name }))} />
                      <Field label="Reason" name="reason" id="rg-reason" required minLength={5} maxLength={500} />
                    </ActionForm>
                  </details>
                )}
              </Card>
              <Card title="Related records">
                {data.links.length === 0 ? <p className="text-sm text-ink/70">No other records refer to this registration yet.</p> : (
                  <ul className="grid gap-2 sm:grid-cols-2">
                    {data.links.map((l) => (
                      <li key={`${l.table}.${l.column}`} className="flex items-center justify-between gap-2 rounded-xl bg-ice/60 px-3 py-2 text-sm">
                        <span>{tableLabel(l.table)}{!commonLinkColumns.has(l.column) &&
                          <span className="text-xs text-ink/60"> ({l.column.replace(/_id$/, "").replace(/_/g, " ")})</span>}</span>
                        <span className="font-black tabular-nums text-ocean">{l.n.toLocaleString("en-KE")}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          )}

          {view === "history" && (
            <>
              <Card title="Registration events">
                <ol className="space-y-3">
                  {[...data.events].reverse().map((e, i) => (
                    <li key={i} className="rounded-xl border border-ice-200 p-3 text-sm">
                      <span className="font-bold text-ocean">{eventLabels[e.event] ?? e.event}</span>
                      <div className="text-xs text-ink/70">{fmtDateTime(e.at, tz)} · {e.by ?? "system"}</div>
                      {e.event === "owner_changed" && <div className="mt-1">{e.from_owner} → {e.to_owner}</div>}
                      {(e.event === "steward_changed" || (e.event === "owner_changed" && e.from_steward !== e.to_steward)) &&
                        <div className="mt-1">Steward {e.from_steward ?? "unassigned"} → {e.to_steward ?? "unassigned"}</div>}
                      {e.event === "registered" && <div className="mt-1">Owner {e.to_owner} · Steward {e.to_steward ?? "unassigned"}</div>}
                      {e.reason && e.event !== "registered" && <div className="mt-1 text-ink/70">{e.reason}</div>}
                    </li>
                  ))}
                </ol>
              </Card>
              <Card title="Record changes">
                <Table head={["When", "Who", "Change"]} empty="No changes logged yet.">
                  {data.changes.map((c) => (
                    <tr key={c.id}>
                      <Td className="whitespace-nowrap text-xs">{fmtDateTime(c.changed_at, tz)}</Td>
                      <Td className="text-xs">{c.by ?? "System"}</Td>
                      <Td><ChangeSummary change={c} /></Td>
                    </tr>
                  ))}
                </Table>
              </Card>
            </>
          )}

          {view === "audit" && (
            <Card title="Audit trail">
              <Table head={["When", "Action", "By", "Outcome"]} empty="No audit entries for this record.">
                {data.trail.map((a, i) => (
                  <tr key={i}>
                    <Td className="whitespace-nowrap text-xs">{fmtDateTime(a.occurred_at, tz)}</Td>
                    <Td className="font-mono text-xs">{a.action}</Td><Td className="text-xs">{a.by ?? "system"}</Td>
                    <Td><Badge tone={a.outcome === "success" ? "mint" : "amber"}>{a.outcome}</Badge></Td>
                  </tr>
                ))}
              </Table>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
