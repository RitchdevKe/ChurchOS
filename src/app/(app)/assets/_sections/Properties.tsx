import { can } from "@/lib/rbac/authz";
import type { Tx } from "@/lib/db";
import { formLists, loadDocuments, loadProperties } from "@/lib/assets/queries";
import {
  AREA_UNITS, DOC_STATE, PROPERTY_STATUS, PROPERTY_USES, RENT_FREQ, TENURE_GAP, TITLE_STATUS, VALUATION_METHOD, annualRent, docLabel, docState,
} from "@/lib/assets/catalog";
import { kes } from "@/lib/fleet/catalog";
import { PartySelect } from "@/components/PartySelect";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, SectionIntro, Stat, Table, Td, fmtDate } from "@/components/ui";
import { endLease, recordDocument, recordLease, recordPropertyValuation, registerProperty } from "../actions";
import { DocumentFields, PropLink, PropertyFields, Select, ctxTx, opts } from "./fields";

// ---------------------------------------------------------------------------
export async function RegisterSection() {
  const { ctx, run, today } = await ctxTx();
  if (!can(ctx.principal, "assets.register.view")) return <NoAccess />;
  const canCreate = can(ctx.principal, "assets.property.create");
  const { rows, lists } = await run(async (tx) => ({
    rows: await loadProperties(tx, ctx.principal, today),
    lists: canCreate ? await formLists(tx) : { units: [], owners: [], entities: [] },
  }));
  return (
    <div className="space-y-5">
      <Card title="Property register">
        <Table head={["Property", "Use", "Title", "Title holder", "Custodian", "Area", "Value", "Status"]} empty="No properties in your scope yet.">
          {rows.map((p) => (
            <tr key={p.id}>
              <Td><PropLink id={p.id} code={p.code} name={p.name} /><div className="font-mono text-xs text-ink/60">{p.code} · {p.county}</div></Td>
              <Td>{PROPERTY_USES[p.use_type]}</Td>
              <Td><Badge tone={TITLE_STATUS[p.title_status].tone}>{TITLE_STATUS[p.title_status].label}</Badge>
                {p.title_number && <div className="font-mono text-xs text-ink/60">{p.title_number}</div>}</Td>
              <Td>{p.legal_owner ?? <span className="text-ink/50">Not recorded</span>}</Td>
              <Td>{p.custodian}</Td>
              <Td className="tabular-nums">{p.area ? `${Number(p.area)} ${AREA_UNITS[p.area_unit!]}` : "-"}</Td>
              <Td className="tabular-nums">{kes(p.value_minor)}</Td>
              <Td><Badge tone={PROPERTY_STATUS[p.status].tone}>{PROPERTY_STATUS[p.status].label}</Badge></Td>
            </tr>
          ))}
        </Table>
      </Card>
      {canCreate && (
        <Card title="Register a property">
          <p className="mb-3 text-sm text-ink/70">One record per title (or per plot where there is no title yet). The title holder, the books that carry it and the unit that uses it are
            recorded separately. An acquisition cost with a date becomes the first valuation.</p>
          <ActionForm action={registerProperty} submitLabel="Register property" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <Field label="Code" name="code" id="new-code" required placeholder="e.g. PRP-014" />
            <PropertyFields units={lists.units} owners={lists.owners} entities={lists.entities} idPrefix="new-" />
          </ActionForm>
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function ValuationsSection() {
  const { ctx, run, today } = await ctxTx();
  if (!can(ctx.principal, "assets.register.view")) return <NoAccess />;
  const canValue = can(ctx.principal, "assets.property.create");
  const { rows, history } = await run(async (tx) => {
    const rows = await loadProperties(tx, ctx.principal, today);
    const history = await tx<{ id: string; property_id: string; code: string; name: string; valuation_date: string; value_minor: string;
      land_value_minor: string | null; method: string; valuer: string | null; reference: string | null; by: string | null }[]>`
      SELECT v.id, v.property_id, p.code, p.name, v.valuation_date::text, v.value_minor::text, v.land_value_minor::text, v.method, v.valuer, v.reference,
             u.display_name AS by
        FROM property_valuations v JOIN properties p ON p.id = v.property_id LEFT JOIN users u ON u.id = v.created_by
       WHERE v.property_id = ANY(${rows.map((r) => r.id)}::uuid[]) ORDER BY v.valuation_date DESC, v.created_at DESC LIMIT 60`;
    return { rows, history };
  });
  const live = rows.filter((r) => r.status !== "disposed");
  const stale = (d: string | null) => !d || Date.parse(today) - Date.parse(d) > 3 * 365 * 86400_000;
  return (
    <div className="space-y-5">
      <SectionIntro text="A current value supports insurance (sum insured), loans and sound decisions on leasing or disposal. Revalue land and buildings at least every 3 to 5 years, ideally by a registered valuer. Valuations are never edited: a correction is a new valuation." />
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label="Portfolio value" value={kes(live.reduce((a, p) => a + BigInt(p.value_minor ?? 0), 0n)).replace("KES ", "")} hint="KES, latest valuation per property" />
        <Stat label="Not valued" value={live.filter((p) => !p.value_minor).length} />
        <Stat label="Older than 3 years" value={live.filter((p) => p.value_minor && stale(p.valuation_date)).length} hint="Due for revaluation" />
      </div>
      <Card title="Current values">
        <Table head={["Property", "Acquisition cost", "Latest value", "Valued on", "State"]} empty="No properties in your scope.">
          {live.map((p) => (
            <tr key={p.id}>
              <Td><PropLink id={p.id} code={p.code} name={p.name} /></Td>
              <Td className="tabular-nums">{kes(p.acquisition_cost_minor)}</Td>
              <Td className="tabular-nums">{kes(p.value_minor)}</Td>
              <Td>{fmtDate(p.valuation_date)}</Td>
              <Td>{!p.value_minor ? <Badge tone="amber">Not valued</Badge> : stale(p.valuation_date) ? <Badge tone="amber">Revalue</Badge> : <Badge tone="mint">Current</Badge>}</Td>
            </tr>
          ))}
        </Table>
      </Card>
      {canValue && (
        <Card title="Record a valuation">
          <ActionForm action={recordPropertyValuation} submitLabel="Record valuation" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <Select label="Property" name="propertyId" id="pv-property" required options={live.map((p) => ({ value: p.id, label: `${p.name} (${p.code})` }))} placeholder="Choose..." className="md:col-span-2" />
            <Field label="Valuation date" name="valuationDate" id="pv-date" type="date" required defaultValue={today} max={today} />
            <Select label="Method" name="method" id="pv-method" options={opts(VALUATION_METHOD)} defaultValue="registered_valuer" />
            <Field label="Total value (KES)" name="value" id="pv-value" required inputMode="decimal" />
            <Field label="Of which land (KES)" name="landValue" id="pv-land" inputMode="decimal" hint="Optional: land is not depreciated, buildings are." />
            <Field label="Valuer" name="valuer" id="pv-valuer" placeholder="Firm and registered valuer" />
            <Field label="Report reference" name="reference" id="pv-ref" />
          </ActionForm>
        </Card>
      )}
      <Card title="Valuation history">
        <Table head={["Property", "Date", "Value", "Land", "Method", "Valuer", "Recorded by"]} empty="No valuations yet.">
          {history.map((v) => (
            <tr key={v.id}>
              <Td><PropLink id={v.property_id} code={v.code} name={v.name} /></Td><Td>{fmtDate(v.valuation_date)}</Td>
              <Td className="tabular-nums">{kes(v.value_minor)}</Td><Td className="tabular-nums">{kes(v.land_value_minor)}</Td>
              <Td>{VALUATION_METHOD[v.method]}</Td><Td>{v.valuer ?? "-"}</Td><Td>{v.by ?? "-"}</Td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
type LeaseRow = {
  id: string; property_id: string; code: string; name: string; direction: string; counterparty: string; premises: string | null; purpose: string | null;
  start_date: string; end_date: string | null; rent_minor: string; rent_frequency: string; deposit_minor: string | null; escalation_bp: number | null;
  agreement_ref: string | null; status: string; terminated_on: string | null; termination_reason: string | null;
};

export async function loadLeases(tx: Tx, propertyIds: string[]) {
  return tx<LeaseRow[]>`
    SELECT l.id, l.property_id, p.code, p.name, l.direction, l.counterparty, l.premises, l.purpose, l.start_date::text, l.end_date::text,
           l.rent_minor::text, l.rent_frequency, l.deposit_minor::text, l.escalation_bp, l.agreement_ref, l.status, l.terminated_on::text, l.termination_reason
      FROM property_leases l JOIN properties p ON p.id = l.property_id
     WHERE l.property_id = ANY(${propertyIds}::uuid[])
     ORDER BY (l.status = 'active') DESC, l.end_date NULLS LAST, l.start_date DESC`;
}

export function LeaseTable({ leases, today, canEnd, showProperty = true }: { leases: LeaseRow[]; today: string; canEnd: boolean; showProperty?: boolean }) {
  return (
    <Table head={[...(showProperty ? ["Property"] : []), "Direction", "Tenant / landlord", "Rent", "Per year", "Term", "Status", ...(canEnd ? [""] : [])]}
      empty="No leases recorded.">
      {leases.map((l) => {
        const overdue = l.status === "active" && l.end_date && l.end_date < today;
        const soon = l.status === "active" && l.end_date && !overdue && Date.parse(l.end_date) - Date.parse(today) <= 90 * 86400_000;
        return (
          <tr key={l.id}>
            {showProperty && <Td><PropLink id={l.property_id} code={l.code} name={l.name} /></Td>}
            <Td>{l.direction === "let_out" ? <Badge tone="mint">Let out</Badge> : <Badge tone="ocean">Leased in</Badge>}</Td>
            <Td className="font-bold">{l.counterparty}{(l.premises || l.purpose) && <div className="text-xs font-normal text-ink/60">{[l.premises, l.purpose].filter(Boolean).join(" · ")}</div>}</Td>
            <Td className="tabular-nums">{kes(l.rent_minor)}<div className="text-xs text-ink/60">{RENT_FREQ[l.rent_frequency]}</div></Td>
            <Td className="tabular-nums">{kes(annualRent(l.rent_minor, l.rent_frequency))}</Td>
            <Td>{fmtDate(l.start_date)} - {l.end_date ? fmtDate(l.end_date) : "open"}
              {l.escalation_bp != null && <div className="text-xs text-ink/60">+{(l.escalation_bp / 100).toFixed(2).replace(/\.00$/, "")}% a year</div>}</Td>
            <Td>{l.status === "terminated" ? <><Badge tone="grey">Terminated {fmtDate(l.terminated_on)}</Badge>{l.termination_reason && <div className="text-xs text-ink/60">{l.termination_reason}</div>}</>
              : l.status === "ended" ? <Badge tone="grey">Ended</Badge>
              : overdue ? <Badge tone="amber">Term passed: renew or end</Badge>
              : soon ? <Badge tone="amber">Ends within 90 days</Badge> : <Badge tone="mint">Active</Badge>}</Td>
            {canEnd && <Td>{l.status === "active" && (
              <details>
                <summary className="cursor-pointer text-xs font-bold text-ocean underline">End lease</summary>
                <ActionForm action={endLease.bind(null, l.id)} submitLabel="Confirm" className="mt-2 grid min-w-56 gap-2"
                  confirm="End this lease? The record is kept as history.">
                  <Select label="Outcome" name="outcome" id={`end-o-${l.id}`} options={[{ value: "ended", label: "Ended at term" }, { value: "terminated", label: "Terminated early" }]} />
                  <Field label="On" name="onDate" id={`end-d-${l.id}`} type="date" required defaultValue={today} />
                  <Field label="Reason (early termination)" name="reason" id={`end-r-${l.id}`} />
                </ActionForm>
              </details>
            )}</Td>}
          </tr>
        );
      })}
    </Table>
  );
}

export function LeaseForm({ properties, today, fixedPropertyId }: { properties: { id: string; label: string }[]; today: string; fixedPropertyId?: string }) {
  return (
    <ActionForm action={recordLease} submitLabel="Record lease" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
      {fixedPropertyId ? <input type="hidden" name="propertyId" value={fixedPropertyId} />
        : <Select label="Property" name="propertyId" id="ls-property" required options={properties.map((p) => ({ value: p.id, label: p.label }))} placeholder="Choose..." className="md:col-span-2" />}
      <Select label="Direction" name="direction" id="ls-direction" options={[{ value: "let_out", label: "Let out (Church is landlord)" }, { value: "leased_in", label: "Leased in (Church is tenant)" }]} />
      <PartySelect use="property_leases" label="Tenant / landlord" name="counterparty" id="ls-counterparty" required />
      <Field label="Premises" name="premises" id="ls-premises" placeholder="e.g. Shop 3, ground floor" />
      <Field label="Purpose" name="purpose" id="ls-purpose" placeholder="e.g. Retail, telecom mast, farming" />
      <Field label="Start" name="startDate" id="ls-start" type="date" required defaultValue={today} />
      <Field label="End" name="endDate" id="ls-end" type="date" hint="Blank for a periodic tenancy." />
      <Field label="Rent (KES)" name="rent" id="ls-rent" required inputMode="decimal" />
      <Select label="Rent is" name="rentFrequency" id="ls-freq" options={opts(RENT_FREQ)} defaultValue="monthly" />
      <Field label="Deposit (KES)" name="deposit" id="ls-deposit" inputMode="decimal" />
      <Field label="Yearly escalation (%)" name="escalation" id="ls-esc" inputMode="decimal" />
      <Field label="Agreement reference" name="agreementRef" id="ls-ref" />
    </ActionForm>
  );
}

export async function LeasesSection() {
  const { ctx, run, today } = await ctxTx();
  if (!can(ctx.principal, "assets.register.view")) return <NoAccess />;
  const canLease = can(ctx.principal, "assets.lease.create");
  const { rows, leases } = await run(async (tx) => {
    const rows = await loadProperties(tx, ctx.principal, today);
    return { rows, leases: await loadLeases(tx, rows.map((r) => r.id)) };
  });
  const active = leases.filter((l) => l.status === "active");
  const sum = (dir: string) => active.filter((l) => l.direction === dir).reduce((a, l) => a + annualRent(l.rent_minor, l.rent_frequency), 0n);
  return (
    <div className="space-y-5">
      <SectionIntro text="Tenancies on Church property (shops, halls, masts, farmland) and premises the Church rents. This is the lease register only: invoicing and receipting rent belong to Finance." />
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label="Active leases" value={active.length} />
        <Stat label="Rent receivable" value={kes(sum("let_out")).replace("KES ", "")} hint="KES per year" />
        <Stat label="Rent payable" value={kes(sum("leased_in")).replace("KES ", "")} hint="KES per year" />
      </div>
      <Card title="Leases & tenancies"><LeaseTable leases={leases} today={today} canEnd={canLease} /></Card>
      {canLease && (
        <Card title="Record a lease">
          <LeaseForm today={today} properties={rows.filter((p) => p.status !== "disposed").map((p) => ({ id: p.id, label: `${p.name} (${p.code})` }))} />
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function DocumentsSection() {
  const { ctx, run, today } = await ctxTx();
  if (!can(ctx.principal, "assets.register.view")) return <NoAccess />;
  const canDoc = can(ctx.principal, "assets.compliance.create");
  const { rows, docs } = await run(async (tx) => {
    const rows = await loadProperties(tx, ctx.principal, today);
    return { rows, docs: await loadDocuments(tx, { properties: rows.map((r) => r.id) }) };
  });
  const noTitleDoc = rows.filter((p) => p.status !== "disposed" && !p.has_title_doc && !TENURE_GAP.has(p.title_status) && p.title_status !== "transfer_pending");
  return (
    <div className="space-y-5">
      <SectionIntro text="Title evidence is the Church's proof of ownership. Record where each original is kept, and keep searches, rates clearances and approvals current. Documents are never deleted; a renewal replaces the earlier one, which stays as history." />
      {noTitleDoc.length > 0 && (
        <p role="status" className="rounded-xl border-2 border-amber-300 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900">
          {noTitleDoc.length} propert{noTitleDoc.length === 1 ? "y is" : "ies are"} marked as titled but no title deed or certificate of lease is recorded:
          {" "}{noTitleDoc.map((p) => p.code).join(", ")}.</p>
      )}
      <Card title="Current documents">
        <Table head={["Property", "Document", "Reference", "Issued", "Expires", "Original kept at", "State"]} empty="No documents recorded.">
          {docs.map((d) => {
            const st = docState(today, d.expires_on);
            return (
              <tr key={d.id}>
                <Td><PropLink id={d.property_id!} code={d.subject} name={d.subject} /></Td>
                <Td className="font-bold">{docLabel(d.doc_type)}</Td>
                <Td className="font-mono text-xs">{d.reference_no ?? "-"}</Td>
                <Td>{fmtDate(d.issued_on)}</Td><Td>{fmtDate(d.expires_on)}</Td><Td>{d.custody ?? "-"}</Td>
                <Td><Badge tone={DOC_STATE[st].tone}>{DOC_STATE[st].label}</Badge></Td>
              </tr>
            );
          })}
        </Table>
      </Card>
      {canDoc && (
        <Card title="Record a document">
          <p className="mb-3 text-sm text-ink/70">To renew an existing document, use the property&apos;s details page so the earlier one is linked as history.</p>
          <ActionForm action={recordDocument} submitLabel="Record document" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <DocumentFields docTypes="property" subjects={rows.map((p) => ({ value: `property:${p.id}`, label: `${p.name} (${p.code})` }))} />
          </ActionForm>
        </Card>
      )}
    </div>
  );
}
