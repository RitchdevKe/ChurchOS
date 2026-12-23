import Link from "next/link";
import { MapPinOff } from "lucide-react";
import { requireContext } from "@/lib/auth/session";
import { withTenant, type Tx } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { audit } from "@/lib/audit/log";
import { loadVehicles, todayIn, custodyUnits, custodyInstitutions, custodyAssociations, personsList, type VehicleRow } from "@/lib/fleet/queries";
import { HolderFields } from "@/components/fleet/HolderFields";
import { toMapVehicle } from "@/lib/fleet/map-data";
import {
  COVER_STATE, OFFLINE_AFTER_HOURS, UNALLOCATED_REASONS, VALUATION_METHODS, VEHICLE_STATUS, kes, holderLabel, daysBetween,
} from "@/lib/fleet/catalog";
import { STATUS_LABELS } from "@/lib/integrations";
import { FleetMap } from "@/components/fleet/FleetMap";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, SectionIntro, Stat, Table, Td, fmtDate, fmtDateTime } from "@/components/ui";
import { registerVehicle, recordValuation, linkTracker } from "../actions";
import { Select, VehicleFields, opts } from "./fields";

export const ctxTx = async () => {
  const ctx = await requireContext();
  const run = <T,>(fn: (tx: Tx) => Promise<T>) => withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, fn);
  return { ctx, run, today: todayIn(ctx.tenant.timezone) };
};

const VehLink = ({ id, reg }: { id: string; reg: string }) =>
  <Link href={`/fleet/vehicles/${id}`} className="font-black text-ocean underline-offset-2 hover:underline">{reg}</Link>;

// ---------------------------------------------------------------------------
export async function MapSection() {
  const { ctx, run, today } = await ctxTx();
  if (!can(ctx.principal, "fleet.vehicle.view")) return <NoAccess />;
  if (!can(ctx.principal, "fleet.tracking.view")) {
    return (
      <Card>
        <div className="flex items-start gap-3 text-sm text-ink/80">
          <MapPinOff className="h-5 w-5 shrink-0 text-ocean" />
          <p>Live locations show where a named custodian is, so they are visible only to roles with the <strong>tracking</strong> permission.
            You can still open the <Link href="/fleet?tab=vehicles" className="font-bold text-ocean underline">vehicle register</Link>.</p>
        </div>
      </Card>
    );
  }
  const rows = await run(async (tx) => {
    const r = await loadVehicles(tx, ctx.principal, today, { permission: "fleet.tracking.view" });
    // Location is personal data: viewing it is audited (blueprint §9).
    await audit(tx, { action: "fleet.tracking.view", entityType: "vehicle_positions", actorUserId: ctx.user.id, details: { vehicles: r.length } });
    return r;
  });
  const active = rows.filter((v) => !["disposed", "written_off"].includes(v.status));
  return (
    <div className="space-y-4">
      <SectionIntro text="Last reported position of every vehicle you are responsible for, on the map of Kenya. Positions come from the tracking provider and refresh every 30 seconds. Click a vehicle for its details." />
      <Card><FleetMap initial={active.map(toMapVehicle)} renderedAt={new Date().toISOString()} /></Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function VehiclesSection() {
  const { ctx, run, today } = await ctxTx();
  if (!can(ctx.principal, "fleet.vehicle.view")) return <NoAccess />;
  const canCreate = can(ctx.principal, "fleet.vehicle.create");
  const { rows, units, institutions, associations, persons, owners, entities } = await run(async (tx) => ({
    rows: await loadVehicles(tx, ctx.principal, today),
    units: canCreate ? await custodyUnits(tx) : [],
    institutions: canCreate ? await custodyInstitutions(tx) : [],
    associations: canCreate ? await custodyAssociations(tx) : [],
    persons: canCreate ? await personsList(tx) : [],
    owners: canCreate ? await tx<{ id: string; name: string }[]>`SELECT id, name FROM legal_entities WHERE status = 'active' ORDER BY name` : [],
    entities: canCreate ? await tx<{ id: string; name: string }[]>`SELECT id, name FROM financial_entities WHERE status = 'active' ORDER BY name` : [],
  }));
  const inUse = rows.filter((v) => !["disposed", "written_off"].includes(v.status));
  const fleetValue = inUse.reduce((a, v) => a + BigInt(v.valuation_minor ?? 0), 0n);
  const attention = inUse.filter((v) => v.cover !== "insured").length;

  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Vehicles in use" value={inUse.length} hint={`${rows.length - inUse.length} disposed or written off`} />
        <Stat label="Current fleet value" value={kes(fleetValue).replace("KES ", "")} hint="KES, latest valuation per vehicle" />
        <Stat label="Insurance needs action" value={attention} hint="Expiring, expired or no cover" />
        <Stat label="Unallocated" value={inUse.filter((v) => v.holder_kind === "unallocated").length} hint={`${inUse.filter((v) => v.holder_kind === "institution").length} held by institutions · see Custody`} />
      </div>
      <Card title="Vehicle register">
        <ul className="space-y-3 md:hidden">
          {rows.length === 0 && <li className="text-sm text-ink/60">No vehicles in your scope yet.</li>}
          {rows.map((v) => (
            <li key={v.id} className="rounded-xl border border-ice-200 p-3">
              <div className="flex items-start justify-between gap-2"><VehLink id={v.id} reg={v.registration_no} /><Badge tone={COVER_STATE[v.cover].tone}>{COVER_STATE[v.cover].label}</Badge></div>
              <p className="text-sm">{v.make} {v.model} · {v.year_of_manufacture}{v.engine_cc ? ` · ${v.engine_cc.toLocaleString("en-KE")} cc` : ""}</p>
              <dl className="mt-2 grid grid-cols-[7rem_1fr] gap-y-1 text-sm">
                <dt className="text-ink/65">Chassis no.</dt><dd className="break-all">{v.chassis_no ?? "Not recorded"}</dd>
                <dt className="text-ink/65">Owner</dt><dd>{v.legal_owner ?? "Not recorded"}</dd>
                <dt className="text-ink/65">Attached to</dt><dd><HolderCell v={v} /></dd>
                <dt className="text-ink/65">Purchased</dt><dd>{v.purchase_date ? fmtDate(v.purchase_date) : "Not recorded"}{v.purchase_value_minor ? `, ${kes(v.purchase_value_minor)}` : ""}</dd>
                <dt className="text-ink/65">Status</dt><dd>{VEHICLE_STATUS[v.status].label}</dd>
              </dl>
            </li>
          ))}
        </ul>
        <div className="hidden md:block"><Table head={["Registration", "Vehicle", "CC / chassis no.", "Registered owner", "Attached to", "Purchased", "Current value", "Insurance", "Status"]} empty="No vehicles in your scope yet.">
          {rows.map((v) => (
            <tr key={v.id}>
              <Td><VehLink id={v.id} reg={v.registration_no} /></Td>
              <Td>{v.make} {v.model}<div className="text-xs text-ink/60">{v.year_of_manufacture}</div></Td>
              <Td>{v.engine_cc ? `${v.engine_cc.toLocaleString("en-KE")} cc` : "-"}<div className="font-mono text-xs text-ink/60">{v.chassis_no}</div></Td>
              <Td>{v.legal_owner ?? "-"}</Td>
              <Td><HolderCell v={v} /></Td>
              <Td className="whitespace-nowrap">{v.purchase_date ? fmtDate(v.purchase_date) : "-"}<div className="text-xs tabular-nums text-ink/60">{v.purchase_value_minor ? kes(v.purchase_value_minor) : ""}</div></Td>
              <Td className="tabular-nums">{kes(v.valuation_minor)}</Td>
              <Td><Badge tone={COVER_STATE[v.cover].tone}>{COVER_STATE[v.cover].label}</Badge>
                {v.policy_end && <div className="text-xs text-ink/60">to {fmtDate(v.policy_end)}</div>}</Td>
              <Td><Badge tone={VEHICLE_STATUS[v.status].tone}>{VEHICLE_STATUS[v.status].label}</Badge></Td>
            </tr>
          ))}
        </Table></div>
      </Card>
      {canCreate && (
        <Card title="Register a vehicle">
          <p className="mb-3 text-sm text-ink/70">Registration records the vehicle&apos;s identity, who holds it and who owns it. Fuel, trips and servicing are recorded separately.
            A purchase value with a purchase date becomes the first valuation.</p>
          <ActionForm action={registerVehicle} submitLabel="Register vehicle" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <Field label="Registration number" name="registrationNo" required placeholder="e.g. KDA 123A" />
            <VehicleFields owners={owners} entities={entities} idPrefix="new-" />
            <HolderFields idPrefix="new-" units={units.map((u) => ({ value: u.id, label: u.name }))}
              institutions={institutions.map((i) => ({ value: i.id, label: `${i.name} (${i.unit})` }))}
              associations={associations.map((a) => ({ value: a.id, label: `${a.name} (${a.unit})` }))}
              persons={persons.map((p) => ({ value: p.id, label: p.name }))} />
            <Field label="Custody from" name="custodySince" type="date" required defaultValue={today} />
          </ActionForm>
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function ValuationsSection() {
  const { ctx, run, today } = await ctxTx();
  if (!can(ctx.principal, "fleet.vehicle.view")) return <NoAccess />;
  const canValue = can(ctx.principal, "fleet.valuation.create");
  const { rows, history } = await run(async (tx) => {
    const rows = await loadVehicles(tx, ctx.principal, today);
    const ids = rows.map((r) => r.id);
    const history = await tx<{ id: string; vehicle_id: string; registration_no: string; valuation_date: string; value_minor: string;
      method: string; valuer: string | null; reference: string | null; by: string | null }[]>`
      SELECT vv.id, vv.vehicle_id, v.registration_no, vv.valuation_date::text, vv.value_minor::text, vv.method, vv.valuer, vv.reference, u.display_name AS by
        FROM vehicle_valuations vv JOIN vehicles v ON v.id = vv.vehicle_id LEFT JOIN users u ON u.id = vv.created_by
       WHERE vv.vehicle_id = ANY(${ids}::uuid[]) ORDER BY vv.valuation_date DESC, vv.created_at DESC LIMIT 50`;
    return { rows, history };
  });
  const stale = (d: string | null) => !d || Date.parse(today) - Date.parse(d) > 365 * 86400_000;
  return (
    <div className="space-y-5">
      <SectionIntro text="Insurers price comprehensive cover on the vehicle's value. Keep a current valuation (at least yearly, usually by an insurer-approved valuer) so the sum insured is neither too low (claims paid only in proportion) nor too high (premium wasted). Valuations are never edited: a correction is a new valuation." />
      <Card title="Current values">
        <Table head={["Vehicle", "Purchase", "Latest valuation", "Valued on", "Method", "Change vs purchase"]} empty="No vehicles in your scope.">
          {rows.map((v) => {
            const p = v.purchase_value_minor ? BigInt(v.purchase_value_minor) : null;
            const c = v.valuation_minor ? BigInt(v.valuation_minor) : null;
            const pct = p && c && p > 0n ? Number(((c - p) * 1000n) / p) / 10 : null;
            return (
              <tr key={v.id}>
                <Td><VehLink id={v.id} reg={v.registration_no} /><div className="text-xs text-ink/60">{v.make} {v.model} · {v.year_of_manufacture}</div></Td>
                <Td className="tabular-nums">{kes(v.purchase_value_minor)}<div className="text-xs text-ink/60">{fmtDate(v.purchase_date)}</div></Td>
                <Td className="tabular-nums font-bold">{kes(v.valuation_minor)}</Td>
                <Td>{fmtDate(v.valuation_date)} {stale(v.valuation_date) && <Badge tone="amber">Due</Badge>}</Td>
                <Td>{v.valuation_method ? VALUATION_METHODS[v.valuation_method] : "-"}</Td>
                <Td className="tabular-nums">{pct == null ? "-" : `${pct > 0 ? "+" : ""}${pct}%`}</Td>
              </tr>
            );
          })}
        </Table>
      </Card>
      {canValue && (
        <Card title="Record a valuation">
          <ActionForm action={recordValuation} submitLabel="Record valuation" className="grid gap-4 md:grid-cols-3">
            <Select label="Vehicle" name="vehicleId" required options={rows.map((v) => ({ value: v.id, label: `${v.registration_no} · ${v.make} ${v.model}` }))} placeholder="Choose..." />
            <Field label="Valuation date" name="valuationDate" type="date" required defaultValue={today} max={today} />
            <Field label="Value (KES)" name="value" required inputMode="decimal" />
            <Select label="Method" name="method" options={opts(VALUATION_METHODS)} defaultValue="valuer_report" />
            <Field label="Valuer" name="valuer" placeholder="Required for valuer or insurer reports" />
            <Field label="Report reference" name="reference" />
          </ActionForm>
        </Card>
      )}
      <Card title="Valuation history">
        <Table head={["Date", "Vehicle", "Value", "Method", "Valuer / reference", "Recorded by"]} empty="No valuations yet.">
          {history.map((h) => (
            <tr key={h.id}>
              <Td>{fmtDate(h.valuation_date)}</Td>
              <Td><VehLink id={h.vehicle_id} reg={h.registration_no} /></Td>
              <Td className="tabular-nums">{kes(h.value_minor)}</Td>
              <Td>{VALUATION_METHODS[h.method]}</Td>
              <Td>{h.valuer ?? "-"}{h.reference && <div className="text-xs text-ink/60">{h.reference}</div>}</Td>
              <Td>{h.by ?? "-"}</Td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function CustodySection() {
  const { ctx, run, today } = await ctxTx();
  if (!can(ctx.principal, "fleet.vehicle.view")) return <NoAccess />;
  const { rows, transfers } = await run(async (tx) => {
    const rows = await loadVehicles(tx, ctx.principal, today);
    const transfers = await tx<{ id: string; vehicle_id: string; registration_no: string; unit: string; person: string | null;
      valid_from: string; valid_to: string | null; reason: string; by: string | null; holder_kind: string; custodian_unit: string;
      custodian_institution: string | null; unallocated_reason: string | null }[]>`
      SELECT c.id, c.vehicle_id, v.registration_no, ou.name AS unit, ou.name AS custodian_unit, trim(coalesce(p.title || ' ', '') || p.full_name) AS person,
             c.valid_from::text, c.valid_to::text, c.reason, u.display_name AS by, c.holder_kind, ins.name AS custodian_institution, c.unallocated_reason
        FROM vehicle_custodians c JOIN vehicles v ON v.id = c.vehicle_id JOIN org_units ou ON ou.id = c.org_unit_id
        LEFT JOIN persons p ON p.id = c.person_id LEFT JOIN users u ON u.id = c.created_by LEFT JOIN institutions ins ON ins.id = c.institution_id
       WHERE c.vehicle_id = ANY(${rows.map((r) => r.id)}::uuid[]) ORDER BY c.valid_from DESC, c.created_at DESC LIMIT 60`;
    return { rows, transfers };
  });
  return (
    <div className="space-y-5">
      <SectionIntro text="Custody is who holds and uses a vehicle: a unit (parish, office) or an institution (such as a school), and where assigned a person. A vehicle nobody holds is unallocated and returns to the Diocese. It is separate from the legal owner on the logbook and from whose books carry it. Transfers close the old custody and open a new one, so history is kept. Open a vehicle to transfer it." />
      <OversightCards rows={rows} today={today} />
      <Card title="Who holds each vehicle">
        <Table head={["Vehicle", "Held by", "Person", "Since", "Legal owner", "Books"]} empty="No vehicles in your scope.">
          {rows.map((v) => (
            <tr key={v.id}>
              <Td><VehLink id={v.id} reg={v.registration_no} /></Td>
              <Td><HolderCell v={{ ...v, custodian_person: null }} /></Td><Td>{v.holder_kind === "unallocated" ? "-" : v.custodian_person ?? "Pool vehicle"}</Td>
              <Td>{fmtDate(v.custody_since)}</Td><Td>{v.legal_owner ?? "Not recorded"}</Td><Td>{v.financial_entity ?? "Not recorded"}</Td>
            </tr>
          ))}
        </Table>
      </Card>
      <Card title="Custody history">
        <Table head={["Vehicle", "Held by", "Person", "From", "To", "Reason", "Recorded by"]} empty="No custody records.">
          {transfers.map((t) => (
            <tr key={t.id}>
              <Td><VehLink id={t.vehicle_id} reg={t.registration_no} /></Td><Td>{holderLabel(t)}</Td><Td>{t.person ?? "-"}</Td>
              <Td>{fmtDate(t.valid_from)}</Td><Td>{t.valid_to ? fmtDate(t.valid_to) : <Badge tone="mint">Current</Badge>}</Td>
              <Td className="max-w-xs">{t.reason}</Td><Td>{t.by ?? "-"}</Td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function TrackingSection() {
  const { ctx, run, today } = await ctxTx();
  if (!can(ctx.principal, "fleet.vehicle.view")) return <NoAccess />;
  const canTrack = can(ctx.principal, "fleet.tracking.view");
  const canConfigure = can(ctx.principal, "fleet.tracking.configure");
  const { rows, integ } = await run(async (tx) => ({
    rows: await loadVehicles(tx, ctx.principal, today),
    integ: (await tx<{ status: string; last_success_at: Date | null; last_error: string | null; settings: Record<string, string> }[]>`
      SELECT status, last_success_at, last_error, settings FROM integrations WHERE kind = 'vehicle_tracking'`)[0],
  }));
  const offlineMs = OFFLINE_AFTER_HOURS * 3600_000;
  const status = integ?.status ?? "not_configured";
  return (
    <div className="space-y-5">
      <Card>
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-lg font-black text-ocean">Tracking provider</h2>
          <Badge tone={status === "active" ? "mint" : status === "error" ? "amber" : "grey"}>{STATUS_LABELS[status]}</Badge>
          {integ?.settings?.provider && <span className="text-sm text-ink/70">{integ.settings.provider}</span>}
          <span className="text-sm text-ink/70">Last batch received: {integ?.last_success_at ? fmtDateTime(integ.last_success_at, ctx.tenant.timezone) : "never"}</span>
          {can(ctx.principal, "settings.integration.view") && (
            <Link href="/settings/integrations?tab=tracking" className="ml-auto text-sm font-bold text-ocean underline">Connection settings</Link>
          )}
        </div>
        <p className="mt-2 text-sm text-ink/70">The provider pushes positions to <code className="rounded bg-ice px-1 font-mono text-xs">POST /api/fleet/positions</code> with
          the diocese id in <code className="rounded bg-ice px-1 font-mono text-xs">X-ChurchOS-Tenant</code> and its key as a Bearer token. Each position names a
          device ID; link each device to its vehicle below.</p>
        {integ?.last_error && <p className="mt-2 text-sm font-semibold text-amber-800">Last error: {integ.last_error}</p>}
      </Card>
      <Card title="Devices">
        <Table head={["Vehicle", "Custodian", "Device ID", "Last position", "Signal", ...(canConfigure ? ["Link device"] : [])]} empty="No vehicles in your scope.">
          {rows.map((v) => {
            const online = v.position_at && Date.now() - new Date(v.position_at).getTime() < offlineMs;
            return (
              <tr key={v.id}>
                <Td><VehLink id={v.id} reg={v.registration_no} /></Td>
                <Td>{v.custodian_unit ?? "-"}</Td>
                <Td className="font-mono text-xs">{v.tracker_device_id ?? "-"}</Td>
                <Td>{canTrack ? (v.position_at ? fmtDateTime(v.position_at, ctx.tenant.timezone) : "None") : "Hidden"}</Td>
                <Td>{!v.tracker_device_id ? <Badge tone="grey">No tracker</Badge> : !canTrack ? "-" : online ? <Badge tone="mint">Online</Badge> : <Badge tone="amber">Offline {OFFLINE_AFTER_HOURS}h+</Badge>}</Td>
                {canConfigure && (
                  <Td>
                    <ActionForm action={linkTracker.bind(null, v.id)} submitLabel="Save" resetOnSuccess={false} className="flex flex-wrap items-center gap-2"
                      submitClassName="inline-flex items-center rounded-lg bg-ocean px-3 py-1.5 text-xs font-bold text-white hover:bg-ocean-700">
                      <label className="sr-only" htmlFor={`dev-${v.id}`}>Device ID for {v.registration_no}</label>
                      <input id={`dev-${v.id}`} name="deviceId" defaultValue={v.tracker_device_id ?? ""} placeholder="Device ID"
                        className="w-40 rounded-lg border border-ice-200 bg-ice-50 px-2 py-1.5 font-mono text-xs" />
                    </ActionForm>
                  </Td>
                )}
              </tr>
            );
          })}
        </Table>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
/** Who holds a vehicle, with the answering unit for institutions and the reason when unallocated. */
function HolderCell({ v }: { v: VehicleRow }) {
  if (v.holder_kind === "unallocated") {
    return <><Badge tone="amber">Unallocated</Badge><div className="text-xs text-ink/60">{UNALLOCATED_REASONS[v.unallocated_reason ?? "other"]}</div></>;
  }
  return (
    <>
      {holderLabel(v)}
      {v.holder_kind === "institution" && <div className="text-xs text-ink/60">Institution · reports to {v.custodian_unit}</div>}
      {v.custodian_person && <div className="text-xs text-ink/60">{v.custodian_person}</div>}
    </>
  );
}

/** Oversight: vehicles held by institutions, and vehicles nobody holds. */
function OversightCards({ rows, today }: { rows: VehicleRow[]; today: string }) {
  const live = rows.filter((v) => !["disposed", "written_off"].includes(v.status));
  const inst = live.filter((v) => v.holder_kind === "institution");
  const pool = live.filter((v) => v.holder_kind === "unallocated");
  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <Card title={`Held by institutions (${inst.length})`}>
        <p className="mb-3 text-xs text-ink/60">Schools and other institutions hold and use these vehicles. The parish they report to and the
          Diocesan Financial Administrator oversee value, insurance and ownership.</p>
        <Table head={["Vehicle", "Institution", "Value", "Insurance", "Legal owner"]} empty="No vehicles held by institutions.">
          {inst.map((v) => (
            <tr key={v.id}>
              <Td><VehLink id={v.id} reg={v.registration_no} /><div className="text-xs text-ink/60">{v.make} {v.model}</div></Td>
              <Td>{v.custodian_institution}<div className="text-xs text-ink/60">reports to {v.custodian_unit}</div></Td>
              <Td className="tabular-nums">{kes(v.valuation_minor)}</Td>
              <Td><Badge tone={COVER_STATE[v.cover].tone}>{COVER_STATE[v.cover].label}</Badge></Td>
              <Td className="text-xs">{v.legal_owner ?? "Not recorded"}</Td>
            </tr>
          ))}
        </Table>
      </Card>
      <Card title={`Unallocated (${pool.length})`}>
        <p className="mb-3 text-xs text-ink/60">Nobody holds these: new vehicles awaiting allocation, or the custodian died, moved or left the country.
          The Diocese answers for them until they are allocated, and they cannot be booked for trips.</p>
        <Table head={["Vehicle", "Why", "Since", "Insurance"]} empty="Every vehicle is allocated.">
          {pool.map((v) => (
            <tr key={v.id}>
              <Td><VehLink id={v.id} reg={v.registration_no} /><div className="text-xs text-ink/60">{v.make} {v.model}</div></Td>
              <Td>{UNALLOCATED_REASONS[v.unallocated_reason ?? "other"]}</Td>
              <Td className="text-xs">{fmtDate(v.custody_since)}{v.custody_since && <div className="text-ink/60">{daysBetween(v.custody_since, today)} days</div>}</Td>
              <Td><Badge tone={COVER_STATE[v.cover].tone}>{COVER_STATE[v.cover].label}</Badge></Td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}
