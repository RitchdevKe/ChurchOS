import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { can } from "@/lib/rbac/authz";
import { audit } from "@/lib/audit/log";
import { loadVehicles, custodyUnits, custodyInstitutions, custodyAssociations, personsList } from "@/lib/fleet/queries";
import { HolderFields } from "@/components/fleet/HolderFields";
import { toMapVehicle } from "@/lib/fleet/map-data";
import {
  BODY_TYPES, CLAIM_STATUS, COVER_LABELS, COVER_STATE, FUEL_TYPES, INCIDENT_TYPES, USAGE_LABELS, VALUATION_METHODS, VEHICLE_STATUS, kes, daysBetween, holderLabel,
} from "@/lib/fleet/catalog";
import { insuranceAdequacy } from "@/lib/fleet/premium";
import { premiumRows } from "@/lib/fleet/premiums";
import { listTrips } from "@/lib/fleet/ops-queries";
import { fuelLevel } from "@/lib/fleet/ops";
import { FleetMap } from "@/components/fleet/FleetMap";
import { ActionForm } from "@/components/ActionForm";
import { RegistrationTag } from "@/components/RegistrationTag";
import { Badge, Card, Field, NoAccess, Table, Td, fmtDate, fmtDateTime } from "@/components/ui";
import { transferCustody, updateVehicle, recordValuation } from "../../actions";
import { ctxTx } from "../../_sections/Fleet";
import { Select, VehicleFields, opts } from "../../_sections/fields";

export const metadata = { title: "Vehicle · Fleet" };
const UUID = /^[0-9a-f-]{36}$/i;

export default async function VehiclePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const { ctx, run, today } = await ctxTx();
  if (!can(ctx.principal, "fleet.vehicle.view")) return <NoAccess />;
  const p = ctx.principal;
  const data = await run(async (tx) => {
    const [v] = await loadVehicles(tx, p, today, { id });
    if (!v) return null;
    const canEdit = can(p, "fleet.vehicle.create");
    const canMove = can(p, "fleet.custody.create");
    const [policies, claims, valuations, custody, positions] = await Promise.all([
      tx<{ id: string; insurer: string; policy_number: string; cover_type: string; start_date: string; end_date: string; sum_insured_minor: string | null;
        total_premium_minor: string; status: string; certificate_number: string | null }[]>`
        SELECT id, insurer, policy_number, cover_type, start_date::text, end_date::text, sum_insured_minor::text, total_premium_minor::text, status, certificate_number
          FROM insurance_policies WHERE vehicle_id = ${id} ORDER BY start_date DESC`,
      tx<{ id: string; claim_no: string; incident_type: string; incident_at: Date; status: string; estimate_minor: string | null; settled_minor: string | null }[]>`
        SELECT id, claim_no, incident_type, incident_at, status, estimate_minor::text, settled_minor::text
          FROM insurance_claims WHERE vehicle_id = ${id} ORDER BY incident_at DESC`,
      tx<{ id: string; valuation_date: string; value_minor: string; method: string; valuer: string | null }[]>`
        SELECT id, valuation_date::text, value_minor::text, method, valuer FROM vehicle_valuations WHERE vehicle_id = ${id}
         ORDER BY valuation_date DESC, created_at DESC`,
      tx<{ id: string; unit: string; person: string | null; valid_from: string; valid_to: string | null; reason: string;
        holder_kind: string; custodian_unit: string; custodian_institution: string | null; unallocated_reason: string | null }[]>`
        SELECT c.id, ou.name AS unit, ou.name AS custodian_unit, trim(coalesce(pe.title || ' ', '') || pe.full_name) AS person, c.valid_from::text, c.valid_to::text, c.reason,
               c.holder_kind, ins.name AS custodian_institution, c.unallocated_reason
          FROM vehicle_custodians c JOIN org_units ou ON ou.id = c.org_unit_id LEFT JOIN persons pe ON pe.id = c.person_id
          LEFT JOIN institutions ins ON ins.id = c.institution_id
         WHERE c.vehicle_id = ${id} ORDER BY c.valid_from DESC`,
      v.lat != null
        ? tx<{ recorded_at: Date; lat: string; lng: string; speed_kph: string | null; ignition: boolean | null }[]>`
            SELECT recorded_at, lat::text, lng::text, speed_kph::text, ignition FROM vehicle_positions WHERE vehicle_id = ${id}
             ORDER BY recorded_at DESC LIMIT 15`
        : Promise.resolve([]),
    ]);
    const forms = {
      units: canMove ? await custodyUnits(tx) : [],
      persons: canMove ? await personsList(tx) : [],
      institutions: canMove ? await custodyInstitutions(tx) : [],
      associations: canMove ? await custodyAssociations(tx) : [],
      owners: canEdit ? await tx<{ id: string; name: string }[]>`SELECT id, name FROM legal_entities WHERE status = 'active' ORDER BY name` : [],
      entities: canEdit ? await tx<{ id: string; name: string }[]>`SELECT id, name FROM financial_entities WHERE status = 'active' ORDER BY name` : [],
    };
    if (v.lat != null) {
      await audit(tx, { action: "fleet.tracking.view", entityType: "vehicles", entityId: id, actorUserId: ctx.user.id });
    }
    const premiums = new Map((await premiumRows(tx, [id], today)).map((r) => [r.id, r]));
    const trips = await listTrips(tx, p, { vehicleId: id, status: ["in_progress", "completed"], limit: 8 });
    return { v, policies, premiums, trips, claims, valuations, custody, positions, forms, canEdit, canMove };
  });
  if (!data) return <NoAccess />;
  const { v, policies, premiums, trips, claims, valuations, custody, positions, forms, canEdit, canMove } = data;
  const adequacy = insuranceAdequacy(v.sum_insured_minor ? BigInt(v.sum_insured_minor) : null, v.valuation_minor ? BigInt(v.valuation_minor) : null);
  const age = new Date(today).getFullYear() - v.year_of_manufacture;
  const daysLeft = v.policy_end ? daysBetween(today, v.policy_end) : null;

  const rows: [string, React.ReactNode][] = [
    ["Make & model", `${v.make} ${v.model}`],
    ["Year of manufacture", `${v.year_of_manufacture} (${age} yr${age === 1 ? "" : "s"} old)`],
    ["Engine capacity", v.engine_cc ? `${v.engine_cc.toLocaleString("en-KE")} cc` : "Not recorded"],
    ["Chassis number", v.chassis_no ?? "Not recorded"],
    ["Engine number", v.engine_no ?? "Not recorded"],
    ["Body / fuel", [v.body_type && BODY_TYPES[v.body_type], v.fuel_type && FUEL_TYPES[v.fuel_type]].filter(Boolean).join(" · ") || "-"],
    ["Usage", USAGE_LABELS[v.usage_class]],
    ["Registered owner", v.legal_owner ?? "Not recorded"],
    ["Attached to", <>{holderLabel(v)}{v.holder_kind === "institution" && <span className="text-xs text-ink/60"> (reports to {v.custodian_unit})</span>}{v.custodian_person && ` · ${v.custodian_person}`}<span className="text-xs text-ink/60">{v.custody_since && ` since ${fmtDate(v.custody_since)}`}</span></>],
    ["Date of purchase", v.purchase_date ? fmtDate(v.purchase_date) : "Not recorded"],
    ["Purchase value", kes(v.purchase_value_minor)],
    ["Current valuation", v.valuation_minor ? <>{kes(v.valuation_minor)} <span className="text-xs text-ink/60">({fmtDate(v.valuation_date)}, {VALUATION_METHODS[v.valuation_method!]})</span></> : "No valuation"],
    ["Insurance", <span key="i" className="flex flex-wrap items-center gap-2"><Badge tone={COVER_STATE[v.cover].tone}>{COVER_STATE[v.cover].label}</Badge>
      {v.insurer && <span>{v.insurer} · {COVER_LABELS[v.cover_type!]} · to {fmtDate(v.policy_end)}{daysLeft != null && ` (${daysLeft} days)`}</span>}</span>],
    ["Books", v.financial_entity ?? "Not recorded"],
    ["Tracker", v.tracker_device_id ?? "None linked"],
  ];

  return (
    <div className="space-y-5">
      <Link href="/fleet?tab=vehicles" className="inline-flex items-center gap-1 text-sm font-bold text-ocean hover:underline"><ArrowLeft className="h-4 w-4" /> Vehicle register</Link>
      <header className="relative overflow-hidden rounded-2xl border-2 border-ocean bg-gradient-to-br from-ocean-900 via-ocean to-ocean-700 px-6 py-5 text-white shadow-md shadow-ocean/20">
        <p className="text-xs font-extrabold uppercase tracking-[0.18em] text-mint">Fleet › Vehicle</p>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h1 className="text-3xl font-black tracking-tight">{v.registration_no}</h1>
          <Badge tone={VEHICLE_STATUS[v.status].tone}>{VEHICLE_STATUS[v.status].label}</Badge>
        </div>
        <p className="text-sm text-ice/85">{v.make} {v.model} · {v.year_of_manufacture}{v.colour && ` · ${v.colour}`}</p>
      </header>
      <RegistrationTag refs={[{ kind: "vehicle", id: id }]} className="mt-3" />

      {adequacy.state === "under" && (
        <p role="alert" className="rounded-xl border-2 border-amber-300 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900">
          Under-insured: the sum insured is {adequacy.ratioPct}% of the latest valuation. A partial loss may be paid only in proportion. Adjust at renewal.</p>
      )}
      {adequacy.state === "over" && (
        <p role="status" className="rounded-xl border-2 border-ocean/20 bg-white px-4 py-3 text-sm font-semibold text-ocean">
          Over-insured: the sum insured is {adequacy.ratioPct}% of the latest valuation, so premium is paid on value the insurer would not pay out.</p>
      )}

      <div className="grid gap-5 xl:grid-cols-[1.1fr_1fr]">
        <Card title="Details">
          <dl className="grid gap-x-4 gap-y-2 text-sm grid-cols-[7.5rem_1fr] sm:grid-cols-[180px_1fr]">
            {rows.map(([k, val]) => (<div key={k} className="contents"><dt className="font-bold text-ocean/70">{k}</dt><dd>{val}</dd></div>))}
          </dl>
        </Card>
        <Card title="Location">
          {v.lat != null ? (
            <>
              <FleetMap initial={[toMapVehicle(v)]} renderedAt={new Date().toISOString()} poll={false} height={300} focusId={v.id} showList={false} />
              <p className="mt-2 text-xs text-ink/60">Last fix {fmtDateTime(v.position_at, ctx.tenant.timezone)}{v.speed_kph != null && ` · ${Math.round(Number(v.speed_kph))} km/h`}</p>
            </>
          ) : <p className="text-sm text-ink/70">{can(p, "fleet.tracking.view") ? "No position received yet." : "Location is visible only to roles with the tracking permission."}</p>}
        </Card>
      </div>

      <Card title="Insurance policies" actions={can(p, "fleet.insurance.view") && <Link href="/fleet/insurance?tab=premiums" className="text-xs font-bold text-ocean underline">Premiums &amp; payments</Link>}>
        <Table head={["Insurer", "Policy no.", "Cover", "Period", "Sum insured", "Premium", "Paid", "Balance", "Status"]} empty="No policies recorded.">
          {policies.map((x) => (
            <tr key={x.id}>
              <Td>{x.insurer}</Td><Td className="font-mono text-xs">{x.policy_number}</Td><Td>{COVER_LABELS[x.cover_type]}</Td>
              <Td>{fmtDate(x.start_date)} - {fmtDate(x.end_date)}</Td><Td className="tabular-nums">{kes(x.sum_insured_minor)}</Td>
              <Td className="tabular-nums">{kes(x.total_premium_minor)}</Td>
              {premiums.get(x.id)!.state === "untracked" ? <><Td>Not tracked</Td><Td>-</Td></>
                : <><Td className="tabular-nums">{kes(premiums.get(x.id)!.paid)}</Td><Td className="font-bold tabular-nums">{kes(premiums.get(x.id)!.balance)}</Td></>}
              <Td>{x.status === "cancelled" ? <Badge tone="grey">Cancelled</Badge> : x.end_date < today ? <Badge tone="grey">Expired</Badge>
                : x.start_date > today ? <Badge tone="ocean">Starts later</Badge> : <Badge tone="mint">In force</Badge>}</Td>
            </tr>
          ))}
        </Table>
      </Card>

      <Card title="Workbook" actions={can(p, "fleet.trip.view") && <Link href={`/fleet/logistics?tab=trips&vehicle=${v.id}`} className="text-xs font-bold text-ocean underline">All entries</Link>}>
        <Table head={["Trip", "Left", "Returned", "Fuel out / in", "Distance", "Signed off"]} empty="This vehicle has no trips yet.">
          {trips.map((t) => (
            <tr key={t.id}>
              <Td><Link href={`/fleet/trips/${t.id}`} className="font-bold text-ocean hover:underline">{t.destination}</Link><div className="text-xs text-ink/60">{t.driver}</div></Td>
              <Td>{fmtDateTime(t.started_at, ctx.tenant.timezone)}</Td><Td>{t.ended_at ? fmtDateTime(t.ended_at, ctx.tenant.timezone) : "On the road"}</Td>
              <Td>{fuelLevel(t.start_fuel)} / {t.ended_at ? fuelLevel(t.end_fuel) : "-"}</Td>
              <Td className="tabular-nums">{t.distance_km != null ? `${t.distance_km.toLocaleString("en-KE")} km` : "-"}</Td><Td>{t.signed_off_by_name ?? "-"}</Td>
            </tr>
          ))}
        </Table>
      </Card>

      <Card title="Claims" actions={<Link href="/fleet/insurance?tab=claims" className="text-xs font-bold text-ocean underline">Report a claim</Link>}>
        <Table head={["Claim", "Incident", "Date", "Estimate", "Settled", "Status"]} empty="No claims.">
          {claims.map((c) => (
            <tr key={c.id}>
              <Td><Link href={`/fleet/claims/${c.id}`} className="font-bold text-ocean underline-offset-2 hover:underline">{c.claim_no}</Link></Td>
              <Td>{INCIDENT_TYPES[c.incident_type]}</Td><Td>{fmtDate(c.incident_at)}</Td>
              <Td className="tabular-nums">{kes(c.estimate_minor)}</Td><Td className="tabular-nums">{kes(c.settled_minor)}</Td>
              <Td><Badge tone={CLAIM_STATUS[c.status].tone}>{CLAIM_STATUS[c.status].label}</Badge></Td>
            </tr>
          ))}
        </Table>
      </Card>

      <div className="grid gap-5 xl:grid-cols-2">
        <Card title="Valuations">
          <Table head={["Date", "Value", "Method", "Valuer"]} empty="No valuations.">
            {valuations.map((x) => (
              <tr key={x.id}><Td>{fmtDate(x.valuation_date)}</Td><Td className="tabular-nums">{kes(x.value_minor)}</Td>
                <Td>{VALUATION_METHODS[x.method]}</Td><Td>{x.valuer ?? "-"}</Td></tr>
            ))}
          </Table>
          {can(p, "fleet.valuation.create") && (
            <ActionForm action={recordValuation} submitLabel="Record valuation" className="mt-4 grid gap-3 sm:grid-cols-2">
              <input type="hidden" name="vehicleId" value={v.id} />
              <Field label="Date" name="valuationDate" id="val-date" type="date" required defaultValue={today} max={today} />
              <Field label="Value (KES)" name="value" id="val-value" required inputMode="decimal" />
              <Select label="Method" name="method" id="val-method" options={opts(VALUATION_METHODS)} defaultValue="valuer_report" />
              <Field label="Valuer" name="valuer" id="val-valuer" />
            </ActionForm>
          )}
        </Card>
        <Card title="Custody history">
          <Table head={["Held by", "Person", "From", "To", "Reason"]} empty="No custody records.">
            {custody.map((c) => (
              <tr key={c.id}><Td>{holderLabel(c)}{c.holder_kind === "institution" && <div className="text-xs text-ink/60">reports to {c.unit}</div>}</Td><Td>{c.person ?? "-"}</Td><Td>{fmtDate(c.valid_from)}</Td>
                <Td>{c.valid_to ? fmtDate(c.valid_to) : <Badge tone="mint">Current</Badge>}</Td><Td>{c.reason}</Td></tr>
            ))}
          </Table>
          {canMove && (
            <ActionForm action={transferCustody.bind(null, v.id)} submitLabel="Save custody change" className="mt-4 grid gap-3 sm:grid-cols-2"
              confirm="Transfer this vehicle? The current custody will be closed on the date you chose.">
              <HolderFields idPrefix="tr-" units={forms.units.map((u) => ({ value: u.id, label: u.name }))}
                institutions={forms.institutions.map((i) => ({ value: i.id, label: `${i.name} (${i.unit})` }))}
                associations={forms.associations.map((a) => ({ value: a.id, label: `${a.name} (${a.unit})` }))}
                persons={forms.persons.map((x) => ({ value: x.id, label: x.name }))} />
              <Field label="Effective from" name="validFrom" id="tr-from" type="date" required defaultValue={today} />
              <Field label="Reason" name="reason" id="tr-reason" required placeholder="e.g. Fr. X transferred to Nairobi; new car awaiting allocation" />
            </ActionForm>
          )}
        </Card>
      </div>

      {positions.length > 0 && (
        <Card title="Recent positions">
          <Table head={["Time", "Latitude", "Longitude", "Speed", "Ignition"]}>
            {positions.map((x) => (
              <tr key={x.recorded_at.toISOString()}><Td>{fmtDateTime(x.recorded_at, ctx.tenant.timezone)}</Td>
                <Td className="tabular-nums">{x.lat}</Td><Td className="tabular-nums">{x.lng}</Td>
                <Td className="tabular-nums">{x.speed_kph != null ? `${Math.round(Number(x.speed_kph))} km/h` : "-"}</Td>
                <Td>{x.ignition == null ? "-" : x.ignition ? "On" : "Off"}</Td></tr>
            ))}
          </Table>
        </Card>
      )}

      {canEdit && (
        <Card title="Edit vehicle details">
          <ActionForm action={updateVehicle.bind(null, v.id)} submitLabel="Save details" resetOnSuccess={false} className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <VehicleFields v={v} owners={forms.owners} entities={forms.entities} idPrefix="edit-" />
            <Select label="Status" name="status" id="edit-status" options={Object.entries(VEHICLE_STATUS).map(([value, s]) => ({ value, label: s.label }))} defaultValue={v.status} />
            <Field label="Disposed on" name="disposedOn" id="edit-disposed" type="date" defaultValue={v.disposed_on ?? ""} hint="Only when the status is Disposed." />
          </ActionForm>
        </Card>
      )}
    </div>
  );
}
