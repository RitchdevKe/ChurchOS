import { can } from "@/lib/rbac/authz";
import type { Tx } from "@/lib/db";
import { formLists, loadDocuments, loadInstitutions, loadProperties } from "@/lib/assets/queries";
import {
  CATEGORIES, DOC_STATE, DOC_TYPES, INSTITUTION_STATUS, KIND_LABEL, METRICS, OWNERSHIP, SHA_STATUS, docLabel, docState, type InstitutionKind,
} from "@/lib/assets/catalog";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, SectionIntro, Stat, Table, Td, fmtDate } from "@/components/ui";
import { recordDocument, recordIndicator, registerInstitution } from "../actions";
import { DocumentFields, InstLink, InstitutionFields, Select, ctxTx, opts } from "./fields";

const PLURAL: Record<InstitutionKind, string> = { school: "schools", health: "health facilities", other: "institutions" };
const HEADLINE: Record<InstitutionKind, string> = { school: "Enrolment", health: "Outpatient visits", other: "Residents" };

export async function propertyOptions(tx: Tx, p: Parameters<typeof loadProperties>[1], today: string) {
  return (await loadProperties(tx, p, today)).filter((x) => x.status !== "disposed").map((x) => ({ id: x.id, name: `${x.name} (${x.code})` }));
}

// ---------------------------------------------------------------------------
export async function InstitutionRegister({ kind }: { kind: InstitutionKind }) {
  const { ctx, run, today } = await ctxTx();
  if (!can(ctx.principal, "assets.register.view")) return <NoAccess />;
  const canCreate = can(ctx.principal, "assets.institution.create");
  const { rows, lists, properties } = await run(async (tx) => ({
    rows: await loadInstitutions(tx, ctx.principal, { kind, today }),
    lists: canCreate ? await formLists(tx) : { units: [], owners: [], entities: [] },
    properties: canCreate ? await propertyOptions(tx, ctx.principal, today) : [],
  }));
  const operational = rows.filter((r) => r.status === "operational");
  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label={`Operational ${PLURAL[kind]}`} value={operational.length} hint={`${rows.length - operational.length} other (construction, suspended, closed)`} />
        <Stat label="Public, Church-sponsored" value={rows.filter((r) => r.ownership === "public_sponsored").length} />
        {kind === "health"
          ? <Stat label="SHA contracted" value={rows.filter((r) => r.sha_status === "contracted").length} hint={`${rows.reduce((a, r) => a + (r.beds ?? 0), 0)} beds in total`} />
          : <Stat label={`${HEADLINE[kind]} (latest)`} value={rows.reduce((a, r) => a + Number(r.headline ?? 0), 0).toLocaleString("en-KE")} hint="Sum of the latest figure per institution" />}
        <Stat label="With expired documents" value={rows.filter((r) => r.expired_docs > 0).length} />
      </div>
      <Card title={`${KIND_LABEL[kind]} register`}>
        <Table head={["Name", "Category", "Owner", "Sponsor", "Reports to", kind === "health" ? "SHA" : HEADLINE[kind], "Status"]}
          empty={`No ${PLURAL[kind]} in your scope yet.`}>
          {rows.map((r) => (
            <tr key={r.id}>
              <Td><InstLink id={r.id} kind={r.kind} name={r.name} /><div className="font-mono text-xs text-ink/60">{r.code} · {r.county}</div></Td>
              <Td>{CATEGORIES[kind][r.category]}{r.keph_level && <div className="text-xs text-ink/60">KEPH level {r.keph_level}</div>}</Td>
              <Td>{r.owner ?? <span className="text-ink/50">-</span>}<div className="text-xs text-ink/60">{OWNERSHIP[r.ownership]}</div></Td>
              <Td>{r.sponsor ?? <span className="text-ink/50">-</span>}</Td>
              <Td>{r.reporting_unit}</Td>
              <Td className="tabular-nums">{kind === "health"
                ? (r.sha_status ? <Badge tone={SHA_STATUS[r.sha_status].tone}>{SHA_STATUS[r.sha_status].label}</Badge> : "-")
                : r.headline ? <>{Number(r.headline).toLocaleString("en-KE")}<div className="text-xs text-ink/60">{r.latest_period}</div></> : "-"}</Td>
              <Td><Badge tone={INSTITUTION_STATUS[r.status].tone}>{INSTITUTION_STATUS[r.status].label}</Badge></Td>
            </tr>
          ))}
        </Table>
      </Card>
      {canCreate && (
        <Card title={`Register a ${KIND_LABEL[kind].toLowerCase()}`}>
          <p className="mb-3 text-sm text-ink/70">Owner, sponsor, operator and the unit it reports to are kept apart: a public school sponsored by the Church is owned by the
            Government, run by its Board, and reports to the parish or education office. Only aggregate figures are kept, never student or patient records.</p>
          <ActionForm action={registerInstitution.bind(null, kind)} submitLabel="Register" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <Field label="Code" name="code" id="new-code" required placeholder={kind === "school" ? "e.g. SCH-012" : kind === "health" ? "e.g. HF-004" : "e.g. INS-003"} />
            <InstitutionFields kind={kind} units={lists.units} owners={lists.owners} properties={properties} idPrefix="new-" />
          </ActionForm>
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function InstitutionCompliance({ kind }: { kind: InstitutionKind }) {
  const { ctx, run, today } = await ctxTx();
  if (!can(ctx.principal, "assets.register.view")) return <NoAccess />;
  const canDoc = can(ctx.principal, "assets.compliance.create");
  const { rows, docs } = await run(async (tx) => {
    const rows = await loadInstitutions(tx, ctx.principal, { kind, today });
    return { rows, docs: await loadDocuments(tx, { institutions: rows.map((r) => r.id) }) };
  });
  const types = Object.keys(DOC_TYPES[kind]);
  // Coverage matrix: which institution holds a current document of each type.
  const held = new Map<string, ReturnType<typeof docState>>();
  for (const d of docs) held.set(`${d.institution_id}:${d.doc_type}`, docState(today, d.expires_on));
  const live = rows.filter((r) => r.status !== "closed");
  return (
    <div className="space-y-5">
      <SectionIntro text={`Licences and certificates each ${KIND_LABEL[kind].toLowerCase()} must hold. A renewal is recorded on the details page and replaces the earlier document, which stays as history.`} />
      <Card title="Coverage">
        <div className="ocean-scroll overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b-2 border-ocean/15 text-left text-xs font-extrabold uppercase tracking-wider text-ocean/80">
                <th className="py-2 pr-3">Name</th>
                {types.map((t) => <th key={t} className="px-2 py-2 align-bottom">{DOC_TYPES[kind][t]}</th>)}
              </tr>
            </thead>
            <tbody>
              {live.map((r) => (
                <tr key={r.id} className="border-b border-ice-200">
                  <td className="py-2 pr-3"><InstLink id={r.id} kind={r.kind} name={r.name} /></td>
                  {types.map((t) => {
                    const st = held.get(`${r.id}:${t}`);
                    return <td key={t} className="px-2 py-2">{st ? <Badge tone={DOC_STATE[st].tone}>{DOC_STATE[st].label}</Badge> : <span className="text-xs text-ink/40">None</span>}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {live.length === 0 && <p className="py-4 text-sm text-ink/60">No {PLURAL[kind]} in your scope.</p>}
        </div>
        <p className="mt-2 text-xs text-ink/60">Not every document applies to every institution (e.g. a day school without a bus needs no bus inspection).</p>
      </Card>
      <Card title="Current documents">
        <Table head={["Institution", "Document", "Reference", "Issuer", "Expires", "State"]} empty="No documents recorded.">
          {docs.map((d) => {
            const st = docState(today, d.expires_on);
            return (
              <tr key={d.id}>
                <Td>{d.subject}</Td><Td className="font-bold">{docLabel(d.doc_type)}</Td>
                <Td className="font-mono text-xs">{d.reference_no ?? "-"}</Td><Td>{d.issuer ?? "-"}</Td><Td>{fmtDate(d.expires_on)}</Td>
                <Td><Badge tone={DOC_STATE[st].tone}>{DOC_STATE[st].label}</Badge></Td>
              </tr>
            );
          })}
        </Table>
      </Card>
      {canDoc && live.length > 0 && (
        <Card title="Record a document">
          <ActionForm action={recordDocument} submitLabel="Record document" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <DocumentFields docTypes={kind} subjects={live.map((r) => ({ value: `institution:${r.id}`, label: `${r.name} (${r.code})` }))} />
          </ActionForm>
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function InstitutionIndicators({ kind }: { kind: InstitutionKind }) {
  const { ctx, run, today } = await ctxTx();
  if (!can(ctx.principal, "assets.register.view")) return <NoAccess />;
  const canRecord = can(ctx.principal, "assets.indicator.create");
  const { rows, figures } = await run(async (tx) => {
    const rows = await loadInstitutions(tx, ctx.principal, { kind, today });
    const figures = await tx<{ institution_id: string; period: string; metric: string; value: string }[]>`
      SELECT institution_id, period, metric, value::text FROM institution_indicators
       WHERE institution_id = ANY(${rows.map((r) => r.id)}::uuid[]) ORDER BY period DESC`;
    return { rows, figures };
  });
  const metrics = Object.keys(METRICS[kind]);
  const periods = [...new Set(figures.map((f) => f.period))].sort().reverse();
  const latest = periods[0];
  const prev = periods[1];
  const val = (id: string, period: string | undefined, m: string) => figures.find((f) => f.institution_id === id && f.period === period && f.metric === m)?.value;
  const fmt = (v: string | undefined) => (v == null ? "-" : Number(v).toLocaleString("en-KE"));
  return (
    <div className="space-y-5">
      <SectionIntro text={`Aggregate figures per ${kind === "school" ? "term or year" : "month, quarter or year"}, for oversight and planning. Counts only: no names, no individual records. Re-entering a figure for the same period corrects it, and the audit trail keeps the earlier value.`} />
      <Card title={latest ? `Latest period: ${latest}` : "Indicators"}>
        <div className="ocean-scroll overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b-2 border-ocean/15 text-left text-xs font-extrabold uppercase tracking-wider text-ocean/80">
                <th className="py-2 pr-3">Name</th>{metrics.map((m) => <th key={m} className="px-2 py-2 text-right">{METRICS[kind][m]}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-ice-200">
                  <td className="py-2 pr-3"><InstLink id={r.id} kind={r.kind} name={r.name} /></td>
                  {metrics.map((m) => {
                    const now = val(r.id, latest, m), before = val(r.id, prev, m);
                    const delta = now != null && before != null ? Number(now) - Number(before) : null;
                    return (
                      <td key={m} className="px-2 py-2 text-right tabular-nums">{fmt(now)}
                        {delta != null && delta !== 0 && <div className="text-[11px] text-ink/60">{delta > 0 ? "+" : ""}{delta.toLocaleString("en-KE")} vs {prev}</div>}
                      </td>
                    );
                  })}
                </tr>
              ))}
              {rows.length > 0 && (
                <tr className="font-extrabold text-ocean">
                  <td className="py-2 pr-3">Total</td>
                  {metrics.map((m) => <td key={m} className="px-2 py-2 text-right tabular-nums">
                    {fmt(String(rows.reduce((a, r) => a + Number(val(r.id, latest, m) ?? 0), 0)))}</td>)}
                </tr>
              )}
            </tbody>
          </table>
          {rows.length === 0 && <p className="py-4 text-sm text-ink/60">No {PLURAL[kind]} in your scope.</p>}
        </div>
      </Card>
      {canRecord && rows.length > 0 && (
        <Card title="Record a figure">
          <ActionForm action={recordIndicator} submitLabel="Save figure" className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
            <Select label="Institution" name="institutionId" id="ind-inst" required options={rows.map((r) => ({ value: r.id, label: r.name }))} placeholder="Choose..." className="md:col-span-2" />
            <Field label="Period" name="period" id="ind-period" required defaultValue={latest ?? today.slice(0, 4)} placeholder="2026, 2026-T1, 2026-Q2 or 2026-03" />
            <Select label="Indicator" name="metric" id="ind-metric" required options={opts(METRICS[kind])} placeholder="Choose..." />
            <Field label="Value" name="value" id="ind-value" required inputMode="decimal" />
            <Field label="Source" name="source" id="ind-source" placeholder={kind === "school" ? "e.g. NEMIS return" : kind === "health" ? "e.g. KHIS / DHIS2 report" : "e.g. Annual report"} className="md:col-span-2" />
          </ActionForm>
        </Card>
      )}
    </div>
  );
}
