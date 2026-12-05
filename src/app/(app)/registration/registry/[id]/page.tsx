import Link from "next/link";
import { notFound } from "next/navigation";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can, scopeFor } from "@/lib/rbac/authz";
import { audit } from "@/lib/audit/log";
import { KINDS, tableLabel } from "@/lib/registry/catalog";
import { auditFor, linkCounts, listRegistrations, recordChanges, registrationEvents } from "@/lib/registry/queries";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, Table, Td, fmtDateTime } from "@/components/ui";
import { Select } from "../../../fleet/_sections/fields";
import { ChangeSummary } from "../../_sections/ChangeSummary";
import { changeRegistration } from "../../registry-actions";

export const metadata = { title: "Registered record · Registration" };

const EVENT: Record<string, string> = {
  registered: "Registered", owner_changed: "Owner changed", steward_changed: "Steward changed", archived: "Archived", restored: "Restored",
};

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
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
      registrationEvents(tx, id), linkCounts(tx, r.kind, r.record_id), recordChanges(tx, def.table, r.record_id), auditFor(tx, r.record_id),
    ]);
    // Reading a person's or login's history is a sensitive read: record it.
    if (["person", "user", "driver"].includes(r.kind)) {
      await audit(tx, { action: "registration.registry.view_record", entityType: r.kind, entityId: r.record_id, actorUserId: ctx.user.id,
        details: { number: r.number } });
    }
    let units: { id: string; name: string }[] = [];
    let stewards: { id: string; name: string }[] = [];
    if (can(p, "registration.registry.approve", { orgUnitId: r.owner_org_unit_id })) {
      const scope = scopeFor(p, "registration.registry.approve");
      const ids = scope === "all" ? null : [...scope];
      units = await tx<{ id: string; name: string }[]>`
        SELECT id, name FROM org_units WHERE status = 'active' AND (${ids}::uuid[] IS NULL OR id = ANY(${ids}::uuid[])) ORDER BY name`;
      stewards = await tx<{ id: string; name: string }[]>`SELECT id, display_name AS name FROM users WHERE status = 'active' ORDER BY display_name`;
    }
    return { r, restricted: false, events, links, changes, trail, units, stewards } as const;
  });
  if (!data) notFound();
  if (!data.r) return <NoAccess />;
  const { r } = data;
  const def = KINDS[r.kind];

  return (
    <>
      <header className="mb-5 rounded-2xl border-2 border-ocean bg-gradient-to-br from-ocean-900 via-ocean to-ocean-700 px-6 py-5 text-white">
        <nav aria-label="Breadcrumb" className="text-xs font-extrabold uppercase tracking-[0.18em] text-mint">
          Registration <span className="mx-1 text-ice/50">›</span> <Link href="/registration/registry" className="hover:underline">Registry</Link>
        </nav>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-black tracking-tight">{r.name ?? "Restricted record"}</h1>
          <Badge tone="mint">{def.label}</Badge>
        </div>
        <p className="mt-1 font-mono text-sm text-ice/85">{r.number}</p>
      </header>

      {data.restricted ? (
        <Card><p className="text-sm text-ink/70">This is a {def.label.toLowerCase()} registered by {r.owner}. Your role does not show personal details, so its history is hidden.</p></Card>
      ) : (
        <div className="grid gap-5 xl:grid-cols-[1fr_22rem]">
          <div className="space-y-5">
            <Card title="Used by">
              {data.links!.length === 0 ? <p className="text-sm text-ink/60">Nothing refers to this record yet.</p> : (
                <ul className="grid gap-2 sm:grid-cols-2">
                  {data.links!.map((l) => (
                    <li key={`${l.table}.${l.column}`} className="flex items-center justify-between rounded-xl bg-ice/60 px-3 py-2 text-sm">
                      <span>{tableLabel(l.table)}{!["vehicle_id", "person_id", "org_unit_id", "financial_entity_id", "fund_id", "driver_id", "property_id", "institution_id"].includes(l.column)
                        && <span className="text-xs text-ink/50"> ({l.column.replace(/_id$/, "").replace(/_/g, " ")})</span>}</span>
                      <span className="font-black tabular-nums text-ocean">{l.n.toLocaleString("en-KE")}</span>
                    </li>
                  ))}
                </ul>
              )}
              <Link href={def.href(r.record_id)} className="mt-3 inline-block text-xs font-bold text-ocean underline">Open in its module</Link>
            </Card>

            <Card title="Change history">
              <p className="mb-3 text-xs text-ink/60">Written by the database on every change. History before the registry started is in the audit trail below.</p>
              <Table head={["When", "Who", "Change"]} empty="No changes logged yet.">
                {data.changes!.map((c) => (
                  <tr key={c.id}>
                    <Td className="whitespace-nowrap text-xs">{fmtDateTime(c.changed_at, tz)}</Td>
                    <Td className="text-xs">{c.by ?? <span className="text-ink/50">system / migration</span>}</Td>
                    <Td><ChangeSummary change={c} /></Td>
                  </tr>
                ))}
              </Table>
            </Card>

            <Card title="Audit trail">
              <Table head={["When", "Action", "By", "Outcome"]} empty="No audit entries for this record.">
                {data.trail!.map((a, i) => (
                  <tr key={i}>
                    <Td className="whitespace-nowrap text-xs">{fmtDateTime(a.occurred_at, tz)}</Td>
                    <Td className="font-mono text-xs">{a.action}</Td><Td className="text-xs">{a.by ?? "system"}</Td>
                    <Td><Badge tone={a.outcome === "success" ? "mint" : "amber"}>{a.outcome}</Badge></Td>
                  </tr>
                ))}
              </Table>
            </Card>
          </div>

          <aside className="space-y-5">
            <Card title="Ownership">
              <dl className="grid grid-cols-[7rem_1fr] gap-y-2 text-sm">
                <dt className="text-ink/60">Owning unit</dt><dd className="font-semibold">{r.owner}</dd>
                <dt className="text-ink/60">Steward</dt><dd>{r.steward ?? <Badge tone="amber">none</Badge>}</dd>
                <dt className="text-ink/60">Registered</dt><dd>{fmtDateTime(r.registered_at, tz)}<div className="text-xs text-ink/60">by {r.registered_by_name ?? "system"}</div></dd>
              </dl>
              <p className="mt-3 text-xs text-ink/60">The owning unit answers for keeping this record right. It is not the legal or canonical owner, which is recorded separately where it applies.</p>
            </Card>

            {data.units!.length > 0 && (
              <Card title="Change owner or steward">
                <ActionForm action={changeRegistration.bind(null, id)} submitLabel="Save change" className="space-y-3">
                  <Select label="Owning unit" name="ownerId" id="rg-owner" defaultValue={r.owner_org_unit_id} options={data.units!.map((u) => ({ value: u.id, label: u.name }))} />
                  <Select label="Steward" name="stewardId" id="rg-steward" defaultValue={r.steward_user_id} placeholder="No steward"
                    options={data.stewards!.map((u) => ({ value: u.id, label: u.name }))} />
                  <Field label="Reason" name="reason" id="rg-reason" required minLength={5} maxLength={500} placeholder="e.g. Vehicle reassigned to Holy Family by decree" />
                </ActionForm>
              </Card>
            )}

            <Card title="Registration history">
              <ol className="space-y-2 text-sm">
                {data.events!.map((e, i) => (
                  <li key={i}>
                    <span className="font-bold text-ocean">{EVENT[e.event] ?? e.event}</span>
                    <span className="ml-2 text-xs text-ink/50">{fmtDateTime(e.at, tz)} · {e.by ?? "system"}</span>
                    {e.event === "owner_changed" && <div className="text-xs">{e.from_owner} → {e.to_owner}</div>}
                    {(e.event === "steward_changed" || (e.event === "owner_changed" && e.from_steward !== e.to_steward)) &&
                      <div className="text-xs">Steward: {e.from_steward ?? "none"} → {e.to_steward ?? "none"}</div>}
                    {e.event === "registered" && <div className="text-xs">Owner {e.to_owner}; steward {e.to_steward ?? "none"}</div>}
                    {e.reason && e.event !== "registered" && <div className="text-xs text-ink/70">{e.reason}</div>}
                  </li>
                ))}
              </ol>
            </Card>
          </aside>
        </div>
      )}
    </>
  );
}
