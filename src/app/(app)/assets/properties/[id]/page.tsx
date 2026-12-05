import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { can } from "@/lib/rbac/authz";
import { formLists, loadDocuments, loadInstitutions, loadProperties } from "@/lib/assets/queries";
import {
  ACQUISITION, AREA_UNITS, DOC_STATE, INSTITUTION_STATUS, KIND_LABEL, PROPERTY_STATUS, PROPERTY_USES, TENURE_GAP, TITLE_STATUS, VALUATION_METHOD,
  docLabel, docState,
} from "@/lib/assets/catalog";
import { kes } from "@/lib/fleet/catalog";
import { AssetMap } from "@/components/assets/AssetMap";
import { ActionForm } from "@/components/ActionForm";
import { RegistrationTag } from "@/components/RegistrationTag";
import { Badge, Card, Field, NoAccess, Table, Td, fmtDate } from "@/components/ui";
import { recordDocument, recordPropertyValuation, updateProperty } from "../../actions";
import { DocumentFields, InstLink, PropertyFields, Select, ctxTx, opts } from "../../_sections/fields";
import { LeaseForm, LeaseTable, loadLeases } from "../../_sections/Properties";

export const metadata = { title: "Property · Assets" };
const UUID = /^[0-9a-f-]{36}$/i;

export default async function PropertyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const { ctx, run, today } = await ctxTx();
  const p = ctx.principal;
  if (!can(p, "assets.register.view")) return <NoAccess />;
  const canEdit = can(p, "assets.property.create");
  const data = await run(async (tx) => {
    const [pr] = await loadProperties(tx, p, today, { id });
    if (!pr) return null;
    const [valuations, leases, docs, history, institutions, lists] = await Promise.all([
      tx<{ id: string; valuation_date: string; value_minor: string; land_value_minor: string | null; method: string; valuer: string | null; reference: string | null }[]>`
        SELECT id, valuation_date::text, value_minor::text, land_value_minor::text, method, valuer, reference FROM property_valuations
         WHERE property_id = ${id} ORDER BY valuation_date DESC, created_at DESC`,
      loadLeases(tx, [id]),
      loadDocuments(tx, { properties: [id] }),
      loadDocuments(tx, { properties: [id] }, true),
      loadInstitutions(tx, p, { today }).then((r) => r.filter((i) => i.property_id === id)),
      canEdit ? formLists(tx) : Promise.resolve({ units: [], owners: [], entities: [] }),
    ]);
    return { pr, valuations, leases, docs, history: history.filter((h) => h.superseded_by), institutions, lists };
  });
  if (!data) return <NoAccess />;
  const { pr, valuations, leases, docs, history, institutions, lists } = data;

  const rows: [string, React.ReactNode][] = [
    ["Use", PROPERTY_USES[pr.use_type]],
    ["Title", <span key="t" className="flex flex-wrap items-center gap-2"><Badge tone={TITLE_STATUS[pr.title_status].tone}>{TITLE_STATUS[pr.title_status].label}</Badge>
      {pr.title_number && <span className="font-mono text-xs">{pr.title_number}</span>}</span>],
    ...(pr.lease_expiry ? [["Lease term ends", fmtDate(pr.lease_expiry)] as [string, React.ReactNode]] : []),
    ["Title holder (legal owner)", pr.legal_owner ?? "Not recorded"],
    ["Books (financial entity)", pr.financial_entity ?? "Not recorded"],
    ["Custodian", pr.custodian],
    ["Location", [pr.location, pr.sub_county, `${pr.county} County`].filter(Boolean).join(", ")],
    ["Area", pr.area ? `${Number(pr.area)} ${AREA_UNITS[pr.area_unit!]}` : "-"],
    ["Acquired", [pr.acquisition && ACQUISITION[pr.acquisition], pr.acquired_on && fmtDate(pr.acquired_on), pr.acquisition_cost_minor && kes(pr.acquisition_cost_minor)].filter(Boolean).join(" · ") || "-"],
    ["Current value", pr.value_minor ? <>{kes(pr.value_minor)} <span className="text-xs text-ink/60">({fmtDate(pr.valuation_date)})</span></> : "No valuation"],
    ["Encumbrances", pr.encumbrances ?? "None recorded"],
    ...(pr.notes ? [["Notes", pr.notes] as [string, React.ReactNode]] : []),
  ];

  return (
    <div className="space-y-5">
      <Link href="/assets/properties" className="inline-flex items-center gap-1 text-sm font-bold text-ocean hover:underline"><ArrowLeft className="h-4 w-4" /> Property register</Link>
      <header className="relative overflow-hidden rounded-2xl border-2 border-ocean bg-gradient-to-br from-ocean-900 via-ocean to-ocean-700 px-6 py-5 text-white shadow-md shadow-ocean/20">
        <p className="text-xs font-extrabold uppercase tracking-[0.18em] text-mint">Assets › Property · {pr.code}</p>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h1 className="text-3xl font-black tracking-tight">{pr.name}</h1>
          <Badge tone={PROPERTY_STATUS[pr.status].tone}>{PROPERTY_STATUS[pr.status].label}</Badge>
        </div>
        <p className="text-sm text-ice/85">{PROPERTY_USES[pr.use_type]} · {pr.custodian} · {pr.county}</p>
      </header>
      <RegistrationTag refs={[{ kind: "property", id: id }]} className="mt-3" />

      {TENURE_GAP.has(pr.title_status) && (
        <p role="alert" className="rounded-xl border-2 border-amber-300 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900">
          Title gap: {TITLE_STATUS[pr.title_status].label.toLowerCase()}. Until a title is issued in the owner&apos;s name, the Church&apos;s ownership can be challenged.
          Record each step (search, survey, transfer) under Documents.</p>
      )}

      <div className="grid gap-5 xl:grid-cols-[1.1fr_1fr]">
        <Card title="Details">
          <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[190px_1fr]">
            {rows.map(([k, val]) => (<div key={k} className="contents"><dt className="font-bold text-ocean/70">{k}</dt><dd>{val}</dd></div>))}
          </dl>
        </Card>
        <Card title="Location">
          {pr.lat && pr.lng ? (
            <AssetMap height={300} assets={[{ id: pr.id, href: `/assets/properties/${pr.id}`, name: pr.name, type: "property", subtitle: `${pr.code} · ${pr.custodian}`,
              lat: Number(pr.lat), lng: Number(pr.lng), alert: TENURE_GAP.has(pr.title_status) || pr.expired_docs > 0 }]} />
          ) : <p className="text-sm text-ink/70">No coordinates recorded. Add latitude and longitude below to show it on the map.</p>}
        </Card>
      </div>

      <Card title="Institutions on this property">
        <Table head={["Name", "Type", "Reports to", "Status"]} empty="No institution is linked to this property.">
          {institutions.map((i) => (
            <tr key={i.id}><Td><InstLink id={i.id} kind={i.kind} name={i.name} /></Td><Td>{KIND_LABEL[i.kind]}</Td><Td>{i.reporting_unit}</Td>
              <Td><Badge tone={INSTITUTION_STATUS[i.status].tone}>{INSTITUTION_STATUS[i.status].label}</Badge></Td></tr>
          ))}
        </Table>
      </Card>

      <section id="documents" className="scroll-mt-24">
        <Card title="Title evidence & documents">
          <Table head={["Document", "Reference", "Issued by", "Issued", "Expires", "Original kept at", "State", ...(can(p, "assets.compliance.create") ? [""] : [])]}
            empty="No documents recorded.">
            {docs.map((d) => {
              const st = docState(today, d.expires_on);
              return (
                <tr key={d.id}>
                  <Td className="font-bold">{docLabel(d.doc_type)}</Td><Td className="font-mono text-xs">{d.reference_no ?? "-"}</Td><Td>{d.issuer ?? "-"}</Td>
                  <Td>{fmtDate(d.issued_on)}</Td><Td>{fmtDate(d.expires_on)}</Td><Td>{d.custody ?? "-"}</Td>
                  <Td><Badge tone={DOC_STATE[st].tone}>{DOC_STATE[st].label}</Badge></Td>
                  {can(p, "assets.compliance.create") && <Td>
                    <details>
                      <summary className="cursor-pointer text-xs font-bold text-ocean underline">Renew</summary>
                      <ActionForm action={recordDocument} submitLabel="Record renewal" className="mt-2 grid min-w-64 gap-2">
                        <input type="hidden" name="subject" value={`property:${pr.id}`} />
                        <input type="hidden" name="docType" value={d.doc_type} />
                        <input type="hidden" name="supersedes" value={d.id} />
                        <input type="hidden" name="custody" value={d.custody ?? ""} />
                        <Field label="New reference" name="referenceNo" id={`rn-ref-${d.id}`} defaultValue={d.reference_no ?? ""} />
                        <Field label="Issued by" name="issuer" id={`rn-iss-${d.id}`} defaultValue={d.issuer ?? ""} />
                        <Field label="Issued on" name="issuedOn" id={`rn-on-${d.id}`} type="date" defaultValue={today} />
                        <Field label="Expires on" name="expiresOn" id={`rn-exp-${d.id}`} type="date" />
                        <Field label="Amount (KES)" name="amount" id={`rn-amt-${d.id}`} inputMode="decimal" />
                      </ActionForm>
                    </details>
                  </Td>}
                </tr>
              );
            })}
          </Table>
          {history.length > 0 && (
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer font-bold text-ocean">Earlier documents ({history.length})</summary>
              <ul className="mt-2 space-y-1 text-ink/70">
                {history.map((h) => <li key={h.id}>{docLabel(h.doc_type)} {h.reference_no && `· ${h.reference_no}`} · {fmtDate(h.issued_on)} to {fmtDate(h.expires_on)} (replaced)</li>)}
              </ul>
            </details>
          )}
          {can(p, "assets.compliance.create") && (
            <div className="mt-4 border-t border-ice-200 pt-4">
              <h3 className="mb-2 text-xs font-extrabold uppercase tracking-wider text-ocean/80">Record a new document</h3>
              <ActionForm action={recordDocument} submitLabel="Record document" className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                <DocumentFields docTypes="property" fixedSubject={`property:${pr.id}`} />
              </ActionForm>
            </div>
          )}
        </Card>
      </section>

      <Card title="Leases & tenancies">
        <LeaseTable leases={leases} today={today} canEnd={can(p, "assets.lease.create")} showProperty={false} />
        {can(p, "assets.lease.create") && pr.status !== "disposed" && (
          <details className="mt-4 border-t border-ice-200 pt-4">
            <summary className="cursor-pointer text-sm font-bold text-ocean">Record a lease</summary>
            <div className="mt-3"><LeaseForm today={today} properties={[]} fixedPropertyId={pr.id} /></div>
          </details>
        )}
      </Card>

      <Card title="Valuations">
        <Table head={["Date", "Value", "Land", "Method", "Valuer", "Reference"]} empty="No valuations.">
          {valuations.map((x) => (
            <tr key={x.id}><Td>{fmtDate(x.valuation_date)}</Td><Td className="tabular-nums">{kes(x.value_minor)}</Td><Td className="tabular-nums">{kes(x.land_value_minor)}</Td>
              <Td>{VALUATION_METHOD[x.method]}</Td><Td>{x.valuer ?? "-"}</Td><Td>{x.reference ?? "-"}</Td></tr>
          ))}
        </Table>
        {canEdit && (
          <ActionForm action={recordPropertyValuation} submitLabel="Record valuation" className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <input type="hidden" name="propertyId" value={pr.id} />
            <Field label="Date" name="valuationDate" id="val-date" type="date" required defaultValue={today} max={today} />
            <Select label="Method" name="method" id="val-method" options={opts(VALUATION_METHOD)} defaultValue="registered_valuer" />
            <Field label="Total value (KES)" name="value" id="val-value" required inputMode="decimal" />
            <Field label="Of which land (KES)" name="landValue" id="val-land" inputMode="decimal" />
            <Field label="Valuer" name="valuer" id="val-valuer" />
            <Field label="Report reference" name="reference" id="val-ref" />
          </ActionForm>
        )}
      </Card>

      {canEdit && (
        <Card title="Edit property details">
          <ActionForm action={updateProperty.bind(null, pr.id)} submitLabel="Save details" resetOnSuccess={false} className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <PropertyFields p={pr} units={lists.units} owners={lists.owners} entities={lists.entities} idPrefix="edit-" />
            <Select label="Status" name="status" id="edit-status" defaultValue={pr.status}
              options={Object.entries(PROPERTY_STATUS).map(([value, s]) => ({ value, label: s.label }))} />
            <Field label="Disposed on" name="disposedOn" id="edit-disposed" type="date" defaultValue={pr.disposed_on ?? ""} hint="Only when the status is Disposed." />
          </ActionForm>
        </Card>
      )}
    </div>
  );
}
