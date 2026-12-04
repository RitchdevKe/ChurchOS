import Link from "next/link";
import { can } from "@/lib/rbac/authz";
import { loadDocuments, loadInstitutions, loadProperties, type InstitutionRow, type PropertyRow } from "@/lib/assets/queries";
import {
  DOC_STATE, EXPIRY_WARNING_DAYS, KIND_LABEL, KIND_PATH, TENURE_GAP, TITLE_STATUS, docLabel, docState, type InstitutionKind,
} from "@/lib/assets/catalog";
import { kes } from "@/lib/fleet/catalog";
import { AssetMap, type MapAsset } from "@/components/assets/AssetMap";
import { Badge, Card, NoAccess, SectionIntro, Stat, Table, Td, fmtDate } from "@/components/ui";
import { ctxTx, InstLink, PropLink } from "./fields";

function groupBy<T>(rows: T[], key: (r: T) => string): [string, T[]][] {
  const m = new Map<string, T[]>();
  for (const r of rows) m.set(key(r), [...(m.get(key(r)) ?? []), r]);
  return [...m.entries()];
}

const live = (p: PropertyRow) => p.status !== "disposed";
const open = (i: InstitutionRow) => i.status !== "closed";

async function portfolio() {
  const { ctx, run, today } = await ctxTx();
  if (!can(ctx.principal, "assets.register.view")) return null;
  const data = await run(async (tx) => {
    const properties = await loadProperties(tx, ctx.principal, today);
    const institutions = await loadInstitutions(tx, ctx.principal, { today });
    return { properties, institutions };
  });
  return { ctx, today, run, ...data };
}

// ---------------------------------------------------------------------------
export async function OverviewSection() {
  const d = await portfolio();
  if (!d) return <NoAccess />;
  const props = d.properties.filter(live);
  const insts = d.institutions.filter(open);
  const value = props.reduce((a, p) => a + BigInt(p.value_minor ?? 0), 0n);
  const rent = props.reduce((a, p) => a + BigInt(p.annual_rent_minor ?? 0), 0n);
  const gaps = props.filter((p) => TENURE_GAP.has(p.title_status));
  const unvalued = props.filter((p) => !p.value_minor);
  const expired = props.reduce((a, p) => a + p.expired_docs, 0) + insts.reduce((a, i) => a + i.expired_docs, 0);
  const byKind = (k: InstitutionKind) => insts.filter((i) => i.kind === k);

  const attention: { key: string; what: React.ReactNode; issue: string; tone: "amber" | "ocean" }[] = [
    ...gaps.map((p) => ({ key: `g${p.id}`, what: <PropLink id={p.id} code={p.code} name={p.name} />, issue: TITLE_STATUS[p.title_status].label, tone: "amber" as const })),
    ...props.filter((p) => p.status === "encroached").map((p) => ({ key: `e${p.id}`, what: <PropLink id={p.id} code={p.code} name={p.name} />, issue: "Encroached", tone: "amber" as const })),
    ...props.filter((p) => p.expired_docs > 0).map((p) => ({ key: `d${p.id}`, what: <PropLink id={p.id} code={p.code} name={p.name} />, issue: `${p.expired_docs} expired document(s)`, tone: "amber" as const })),
    ...insts.filter((i) => i.expired_docs > 0).map((i) => ({ key: `i${i.id}`, what: <InstLink id={i.id} kind={i.kind} name={i.name} />, issue: `${i.expired_docs} expired licence / certificate(s)`, tone: "amber" as const })),
    ...unvalued.map((p) => ({ key: `v${p.id}`, what: <PropLink id={p.id} code={p.code} name={p.name} />, issue: "No valuation on record", tone: "ocean" as const })),
  ];

  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Properties" value={props.length} hint={`${d.properties.length - props.length} disposed`} />
        <Stat label="Portfolio value" value={kes(value).replace("KES ", "")} hint={`KES, latest valuation; ${unvalued.length} not valued`} />
        <Stat label="Title gaps" value={gaps.length} hint="Allotment letter, sale agreement, no documents or disputed" />
        <Stat label="Rent receivable" value={kes(rent).replace("KES ", "")} hint="KES per year, active leases let out" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {(["school", "health", "other"] as InstitutionKind[]).map((k) => (
          <Link key={k} href={`/assets/${KIND_PATH[k]}`} className="block rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-mint">
            <Stat label={k === "school" ? "Schools" : k === "health" ? "Health facilities" : "Other institutions"} value={byKind(k).length}
              hint={k === "health" ? `${byKind(k).reduce((a, i) => a + (i.beds ?? 0), 0)} beds in total` : `${byKind(k).filter((i) => i.status === "operational").length} operational`} />
          </Link>
        ))}
        <Link href="/assets?tab=expiring" className="block rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-mint">
          <Stat label="Expired documents" value={expired} hint="Title evidence, licences and certificates" />
        </Link>
      </div>

      <Card title="Needs attention">
        <Table head={["Property or institution", "Issue"]} empty="Nothing needs attention.">
          {attention.map((a) => (
            <tr key={a.key}><Td>{a.what}</Td><Td><Badge tone={a.tone}>{a.issue}</Badge></Td></tr>
          ))}
        </Table>
      </Card>

      <Card title="Properties by custodian">
        <Table head={["Custodian", "Properties", "Value", "Title gaps", "Institutions on them"]} empty="No properties in your scope.">
          {groupBy(props, (p) => p.custodian).map(([unit, list]) => (
            <tr key={unit}>
              <Td className="font-bold">{unit}</Td>
              <Td className="tabular-nums">{list.length}</Td>
              <Td className="tabular-nums">{kes(list.reduce((a, p) => a + BigInt(p.value_minor ?? 0), 0n))}</Td>
              <Td className="tabular-nums">{list.filter((p) => TENURE_GAP.has(p.title_status)).length}</Td>
              <Td className="tabular-nums">{list.reduce((a, p) => a + p.institutions, 0)}</Td>
            </tr>
          ))}
        </Table>
      </Card>
      <p className="text-xs text-ink/60">Values are the latest recorded valuation, not book value. Book value and depreciation belong to Accounting.</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function MapSection() {
  const d = await portfolio();
  if (!d) return <NoAccess />;
  const assets: MapAsset[] = [
    ...d.properties.filter((p) => live(p) && p.lat && p.lng).map((p) => ({
      id: p.id, href: `/assets/properties/${p.id}`, name: p.name, type: "property" as const,
      subtitle: `${p.code} · ${p.custodian} · ${TITLE_STATUS[p.title_status].label}`,
      lat: Number(p.lat), lng: Number(p.lng), alert: TENURE_GAP.has(p.title_status) || p.expired_docs > 0 || p.status === "encroached",
    })),
    ...d.institutions.filter((i) => open(i) && i.lat && i.lng).map((i) => ({
      id: i.id, href: `/assets/${KIND_PATH[i.kind]}/${i.id}`, name: i.name, type: i.kind,
      subtitle: `${KIND_LABEL[i.kind]} · ${i.reporting_unit}${i.head_name ? ` · ${i.head_title ?? "Head"}: ${i.head_name}` : ""}`,
      lat: Number(i.lat), lng: Number(i.lng), alert: i.expired_docs > 0,
    })),
  ];
  const missing = d.properties.filter((p) => live(p) && !p.lat).length + d.institutions.filter((i) => open(i) && !i.lat).length;
  return (
    <div className="space-y-4">
      <SectionIntro text="Every property and institution in your scope that has map coordinates. Use the buttons to show or hide a type; click a marker for its details." />
      <Card><AssetMap assets={assets} /></Card>
      {missing > 0 && <p className="text-xs text-ink/60">{missing} record(s) have no coordinates yet. Add latitude and longitude on their details page.</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function ExpiringSection() {
  const d = await portfolio();
  if (!d) return <NoAccess />;
  const docs = await d.run((tx) => loadDocuments(tx, { properties: d.properties.map((p) => p.id), institutions: d.institutions.map((i) => i.id) }));
  const due = docs.filter((x) => ["expired", "expiring"].includes(docState(d.today, x.expires_on)));
  const kindOf = (x: (typeof docs)[number]) => x.subject_kind as "property" | InstitutionKind;
  const href = (x: (typeof docs)[number]) => x.property_id ? `/assets/properties/${x.property_id}` : `/assets/${KIND_PATH[kindOf(x) as InstitutionKind]}/${x.institution_id}`;
  return (
    <div className="space-y-4">
      <SectionIntro text={`Title evidence, licences and certificates that have expired or expire within ${EXPIRY_WARNING_DAYS} days. Renew from the record's details page: the renewal is a new document and the old one is kept as history.`} />
      <Card title={`Expired or due within ${EXPIRY_WARNING_DAYS} days (${due.length})`}>
        <Table head={["Document", "For", "Reference", "Expires", "State", ""]} empty="Nothing has expired or is due soon.">
          {due.map((x) => {
            const st = docState(d.today, x.expires_on);
            return (
              <tr key={x.id}>
                <Td className="font-bold">{docLabel(x.doc_type)}</Td>
                <Td>{x.subject}<div className="text-xs text-ink/60">{x.subject_kind === "property" ? "Property" : KIND_LABEL[kindOf(x) as InstitutionKind]}</div></Td>
                <Td className="font-mono text-xs">{x.reference_no ?? "-"}</Td>
                <Td>{fmtDate(x.expires_on)}</Td>
                <Td><Badge tone={DOC_STATE[st].tone}>{DOC_STATE[st].label}</Badge></Td>
                <Td><Link href={`${href(x)}#documents`} className="text-xs font-bold text-ocean underline">Renew</Link></Td>
              </tr>
            );
          })}
        </Table>
      </Card>
    </div>
  );
}

