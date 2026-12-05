import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { can } from "@/lib/rbac/authz";
import { formLists, loadDocuments, loadInstitutions } from "@/lib/assets/queries";
import {
  CATEGORIES, DOC_STATE, INSTITUTION_STATUS, KIND_LABEL, KIND_PATH, METRICS, OWNERSHIP, SCHOOL_BOARDING, SCHOOL_CURRICULUM, SCHOOL_GENDER, SHA_STATUS,
  docLabel, docState, type InstitutionKind,
} from "@/lib/assets/catalog";
import { AssetMap } from "@/components/assets/AssetMap";
import { ActionForm } from "@/components/ActionForm";
import { RegistrationTag } from "@/components/RegistrationTag";
import { Badge, Card, Field, NoAccess, Table, Td, fmtDate } from "@/components/ui";
import { recordDocument, recordIndicator, updateInstitution } from "../actions";
import { DocumentFields, InstitutionFields, PropLink, Select, ctxTx, opts } from "./fields";
import { propertyOptions } from "./Institutions";

const UUID = /^[0-9a-f-]{36}$/i;
const SUB_LABEL: Record<InstitutionKind, string> = { school: "School register", health: "Facility register", other: "Institution register" };

export async function InstitutionDetail({ id, kind }: { id: string; kind: InstitutionKind }) {
  if (!UUID.test(id)) notFound();
  const { ctx, run, today } = await ctxTx();
  const p = ctx.principal;
  if (!can(p, "assets.register.view")) return <NoAccess />;
  const canEdit = can(p, "assets.institution.create");
  const canDoc = can(p, "assets.compliance.create");
  const canInd = can(p, "assets.indicator.create");
  const data = await run(async (tx) => {
    const [i] = await loadInstitutions(tx, p, { id, today });
    if (!i || i.kind !== kind) return null;
    const [docs, history, figures, lists, properties] = await Promise.all([
      loadDocuments(tx, { institutions: [id] }),
      loadDocuments(tx, { institutions: [id] }, true),
      tx<{ period: string; metric: string; value: string; source: string | null }[]>`
        SELECT period, metric, value::text, source FROM institution_indicators WHERE institution_id = ${id} ORDER BY period DESC, metric`,
      canEdit ? formLists(tx) : Promise.resolve({ units: [], owners: [], entities: [] }),
      canEdit ? propertyOptions(tx, p, today) : Promise.resolve([]),
    ]);
    return { i, docs, history: history.filter((h) => h.superseded_by), figures, lists, properties };
  });
  if (!data) notFound();
  const { i, docs, history, figures, lists, properties } = data;
  const periods = [...new Set(figures.map((f) => f.period))].slice(0, 6);
  const metrics = Object.keys(METRICS[kind]);

  const rows: [string, React.ReactNode][] = [
    ["Category", CATEGORIES[kind][i.category]],
    ["Ownership", OWNERSHIP[i.ownership]],
    ["Owner", i.owner ?? "Not recorded"],
    ["Sponsor", i.sponsor ?? "None"],
    ["Operator / manager", i.operator_name ?? "Not recorded"],
    ["Reports to", i.reporting_unit],
    ["On property", i.property_id ? <PropLink id={i.property_id} code={i.property!} name={i.property!} /> : "Not linked"],
    ["Registration", [i.registration_number, i.regulator].filter(Boolean).join(" · ") || "-"],
    ["Location", [i.location, `${i.county} County`].filter(Boolean).join(", ")],
    ["Head", i.head_name ? `${i.head_title ?? "Head"}: ${i.head_name}` : "-"],
    ["Contact", [i.phone, i.email].filter(Boolean).join(" · ") || "-"],
    ["Established", i.established_year ?? "-"],
    ...(kind === "school" ? [["School type", [i.gender && SCHOOL_GENDER[i.gender], i.boarding && SCHOOL_BOARDING[i.boarding], i.curriculum && SCHOOL_CURRICULUM[i.curriculum]].filter(Boolean).join(" · ") || "-"] as [string, React.ReactNode]] : []),
    ...(kind === "health" ? [
      ["KEPH level", i.keph_level ? `Level ${i.keph_level}` : "-"] as [string, React.ReactNode],
      ["Beds", i.beds ?? "-"] as [string, React.ReactNode],
      ["SHA", i.sha_status ? <Badge key="s" tone={SHA_STATUS[i.sha_status].tone}>{SHA_STATUS[i.sha_status].label}</Badge> : "-"] as [string, React.ReactNode],
    ] : []),
    ...(i.notes ? [["Notes", i.notes] as [string, React.ReactNode]] : []),
  ];

  return (
    <div className="space-y-5">
      <Link href={`/assets/${KIND_PATH[kind]}`} className="inline-flex items-center gap-1 text-sm font-bold text-ocean hover:underline"><ArrowLeft className="h-4 w-4" /> {SUB_LABEL[kind]}</Link>
      <header className="relative overflow-hidden rounded-2xl border-2 border-ocean bg-gradient-to-br from-ocean-900 via-ocean to-ocean-700 px-6 py-5 text-white shadow-md shadow-ocean/20">
        <p className="text-xs font-extrabold uppercase tracking-[0.18em] text-mint">Assets › {KIND_LABEL[kind]} · {i.code}</p>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h1 className="text-3xl font-black tracking-tight">{i.name}</h1>
          <Badge tone={INSTITUTION_STATUS[i.status].tone}>{INSTITUTION_STATUS[i.status].label}</Badge>
        </div>
        <p className="text-sm text-ice/85">{CATEGORIES[kind][i.category]} · {i.reporting_unit} · {i.county}</p>
      </header>
      <RegistrationTag refs={[{ kind: "institution", id: id }]} className="mt-3" />

      {i.expired_docs > 0 && (
        <p role="alert" className="rounded-xl border-2 border-amber-300 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900">
          {i.expired_docs} licence or certificate{i.expired_docs === 1 ? " has" : "s have"} expired. Renew below.</p>
      )}

      <div className="grid gap-5 xl:grid-cols-[1.1fr_1fr]">
        <Card title="Details">
          <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[170px_1fr]">
            {rows.map(([k, val]) => (<div key={k} className="contents"><dt className="font-bold text-ocean/70">{k}</dt><dd>{val}</dd></div>))}
          </dl>
          <p className="mt-3 text-xs text-ink/60">Owner, sponsor, operator and reporting unit are separate on purpose: none is inferred from another.</p>
        </Card>
        <Card title="Location">
          {i.lat && i.lng ? (
            <AssetMap height={300} assets={[{ id: i.id, href: `/assets/${KIND_PATH[kind]}/${i.id}`, name: i.name, type: kind, subtitle: `${i.code} · ${i.reporting_unit}`,
              lat: Number(i.lat), lng: Number(i.lng), alert: i.expired_docs > 0 }]} />
          ) : <p className="text-sm text-ink/70">No coordinates recorded.</p>}
        </Card>
      </div>

      <Card title="Indicators (aggregate only)">
        {periods.length ? (
          <div className="ocean-scroll overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <thead><tr className="border-b-2 border-ocean/15 text-left text-xs font-extrabold uppercase tracking-wider text-ocean/80">
                <th className="py-2 pr-3">Indicator</th>{periods.map((x) => <th key={x} className="px-2 py-2 text-right">{x}</th>)}</tr></thead>
              <tbody>
                {metrics.map((m) => (
                  <tr key={m} className="border-b border-ice-200">
                    <td className="py-2 pr-3 font-bold">{METRICS[kind][m]}</td>
                    {periods.map((x) => {
                      const f = figures.find((y) => y.period === x && y.metric === m);
                      return <td key={x} className="px-2 py-2 text-right tabular-nums">{f ? Number(f.value).toLocaleString("en-KE") : "-"}</td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="text-sm text-ink/70">No figures recorded yet.</p>}
        {canInd && (
          <ActionForm action={recordIndicator} submitLabel="Save figure" className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <input type="hidden" name="institutionId" value={i.id} />
            <Field label="Period" name="period" id="ind-period" required defaultValue={periods[0] ?? today.slice(0, 4)} />
            <Select label="Indicator" name="metric" id="ind-metric" required options={opts(METRICS[kind])} placeholder="Choose..." />
            <Field label="Value" name="value" id="ind-value" required inputMode="decimal" />
            <Field label="Source" name="source" id="ind-source" />
          </ActionForm>
        )}
      </Card>

      <section id="documents" className="scroll-mt-24">
        <Card title="Licences & compliance documents">
          <Table head={["Document", "Reference", "Issued by", "Issued", "Expires", "State", ...(canDoc ? [""] : [])]} empty="No documents recorded.">
            {docs.map((d) => {
              const st = docState(today, d.expires_on);
              return (
                <tr key={d.id}>
                  <Td className="font-bold">{docLabel(d.doc_type)}</Td><Td className="font-mono text-xs">{d.reference_no ?? "-"}</Td><Td>{d.issuer ?? "-"}</Td>
                  <Td>{fmtDate(d.issued_on)}</Td><Td>{fmtDate(d.expires_on)}</Td>
                  <Td><Badge tone={DOC_STATE[st].tone}>{DOC_STATE[st].label}</Badge></Td>
                  {canDoc && <Td>
                    <details>
                      <summary className="cursor-pointer text-xs font-bold text-ocean underline">Renew</summary>
                      <ActionForm action={recordDocument} submitLabel="Record renewal" className="mt-2 grid min-w-64 gap-2">
                        <input type="hidden" name="subject" value={`institution:${i.id}`} />
                        <input type="hidden" name="docType" value={d.doc_type} />
                        <input type="hidden" name="supersedes" value={d.id} />
                        <input type="hidden" name="custody" value={d.custody ?? ""} />
                        <Field label="New reference" name="referenceNo" id={`rn-ref-${d.id}`} defaultValue={d.reference_no ?? ""} />
                        <Field label="Issued by" name="issuer" id={`rn-iss-${d.id}`} defaultValue={d.issuer ?? ""} />
                        <Field label="Issued on" name="issuedOn" id={`rn-on-${d.id}`} type="date" defaultValue={today} />
                        <Field label="Expires on" name="expiresOn" id={`rn-exp-${d.id}`} type="date" />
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
          {canDoc && (
            <div className="mt-4 border-t border-ice-200 pt-4">
              <h3 className="mb-2 text-xs font-extrabold uppercase tracking-wider text-ocean/80">Record a new document</h3>
              <ActionForm action={recordDocument} submitLabel="Record document" className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                <DocumentFields docTypes={kind} fixedSubject={`institution:${i.id}`} />
              </ActionForm>
            </div>
          )}
        </Card>
      </section>

      {canEdit && (
        <Card title="Edit details">
          <ActionForm action={updateInstitution.bind(null, i.id)} submitLabel="Save details" resetOnSuccess={false} className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <InstitutionFields kind={kind} i={i} units={lists.units} owners={lists.owners} properties={properties} idPrefix="edit-" />
            <Select label="Status" name="status" id="edit-status" defaultValue={i.status}
              options={Object.entries(INSTITUTION_STATUS).map(([value, s]) => ({ value, label: s.label }))} />
          </ActionForm>
        </Card>
      )}
    </div>
  );
}
