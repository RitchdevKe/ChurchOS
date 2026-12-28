import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { can } from "@/lib/rbac/authz";
import type { Tx } from "@/lib/db";
import { loadVehicles, type VehicleRow } from "@/lib/fleet/queries";
import {
  CLAIM_DOCUMENTS, CLAIM_STATUS, COVER_LABELS, COVER_STATE, INCIDENT_TYPES, USAGE_LABELS, kes, daysBetween,
} from "@/lib/fleet/catalog";
import {
  EXTENSIONS, EXTENSION_LABELS, expectedPremium, insuranceAdequacy, isRateParams, rateCode,
  type CoverType, type InsuranceRateParams, type UsageClass,
} from "@/lib/fleet/premium";
import { bpToPercent } from "@/lib/settings/guards";
import { PartySelect } from "@/components/PartySelect";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, SectionIntro, Stat, Table, Td, btnDanger, btnMint, fmtDate, inputCls, labelCls } from "@/components/ui";
import { cancelPolicy, decideRate, draftRate, recordPolicy, reportClaim, withdrawRate } from "../insurance-actions";
import { premiumRows } from "@/lib/fleet/premiums";
import { ctxTx } from "./Fleet";
import { Select, opts, toMoneyInput } from "./fields";

const RENEWAL_LOOKAHEAD_DAYS = 60;

type Rate = { id: string; code: string; name: string; version: number; valid_from: string; source_reference: string | null; params: InsuranceRateParams };

async function approvedRates(tx: Tx, today: string): Promise<Map<string, Rate>> {
  const rows = await tx<Rate[]>`
    SELECT id, code, name, version, valid_from::text, source_reference, params FROM policy_rules
     WHERE kind = 'insurance_rate' AND status = 'approved' AND valid_from <= ${today}::date AND (valid_to IS NULL OR valid_to > ${today}::date)`;
  return new Map(rows.filter((r) => isRateParams(r.params)).map((r) => [r.code, r]));
}

async function insuranceScope(tx: Tx, ctx: Awaited<ReturnType<typeof ctxTx>>["ctx"], today: string) {
  return loadVehicles(tx, ctx.principal, today, { permission: "fleet.insurance.view" });
}

const VehLink = ({ id, reg }: { id: string; reg: string }) =>
  <Link href={`/fleet/vehicles/${id}`} className="font-black text-ocean underline-offset-2 hover:underline">{reg}</Link>;

function addDays(iso: string, n: number) {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function addYear(iso: string) {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
export async function OverviewSection() {
  const { ctx, run, today } = await ctxTx();
  if (!can(ctx.principal, "fleet.insurance.view")) return <NoAccess />;
  const { vehicles, openClaims, owing } = await run(async (tx) => {
    const vehicles = (await insuranceScope(tx, ctx, today)).filter((v) => !["disposed", "written_off"].includes(v.status));
    const openClaims = await tx<{ n: number; exposure: string | null }[]>`
      SELECT count(*)::int AS n, sum(coalesce(offer_minor, assessed_minor, estimate_minor))::text AS exposure FROM insurance_claims
       WHERE vehicle_id = ANY(${vehicles.map((v) => v.id)}::uuid[]) AND status NOT IN ('settled','rejected','withdrawn')`;
    return { vehicles, openClaims: openClaims[0], owing: (await premiumRows(tx, vehicles.map((v) => v.id), today)).reduce((a, r) => a + r.balance, 0n) };
  });
  const by = (s: string) => vehicles.filter((v) => v.cover === s);
  const lapsed = [...by("expired"), ...by("uninsured")];
  const premium = vehicles.reduce((a, v) => a + BigInt(v.total_premium_minor ?? 0), 0n);
  const adequacy = vehicles.map((v) => ({ v, a: insuranceAdequacy(v.sum_insured_minor ? BigInt(v.sum_insured_minor) : null, v.valuation_minor ? BigInt(v.valuation_minor) : null) }))
    .filter((x) => x.a.state === "under" || x.a.state === "over");
  const upcoming = vehicles.filter((v) => v.policy_end && daysBetween(today, v.policy_end) <= RENEWAL_LOOKAHEAD_DAYS)
    .sort((a, b) => a.policy_end!.localeCompare(b.policy_end!));

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-5">
        <Stat label="Insured" value={by("insured").length + by("expiring").length} hint={`of ${vehicles.length} vehicles in use`} />
        <Stat label="Renew in 30 days" value={by("expiring").length} />
        <Stat label="Not covered" value={lapsed.length} hint="Expired or no policy" />
        <Stat label="Open claims" value={openClaims?.n ?? 0} hint={openClaims?.exposure ? `${kes(openClaims.exposure)} claimed` : undefined} />
        <Stat label="Premiums owing" value={kes(owing).replace("KES ", "")} hint={`KES, of ${kes(premium).replace("KES ", "")} on current cover`} />
      </div>
      {lapsed.length > 0 && (
        <div role="alert" className="flex items-start gap-3 rounded-2xl border-2 border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <ShieldAlert className="h-5 w-5 shrink-0" />
          <div><p className="font-bold">Driving without at least third-party cover is an offence under the Insurance (Motor Vehicle Third Party Risks) Act (Cap. 405).</p>
            <p>Not covered today: {lapsed.map((v, i) => <span key={v.id}>{i > 0 && ", "}<VehLink id={v.id} reg={v.registration_no} /></span>)}.</p></div>
        </div>
      )}
      <div className="grid gap-5 xl:grid-cols-2">
        <Card title={`Renewals in the next ${RENEWAL_LOOKAHEAD_DAYS} days`} actions={<Link href="/fleet/insurance?tab=renewals" className="text-xs font-bold text-ocean underline">Price renewals</Link>}>
          <Table head={["Vehicle", "Insurer", "Ends", "Days"]} empty="Nothing due.">
            {upcoming.map((v) => (
              <tr key={v.id}><Td><VehLink id={v.id} reg={v.registration_no} /></Td><Td>{v.insurer}</Td><Td>{fmtDate(v.policy_end)}</Td>
                <Td><Badge tone={daysBetween(today, v.policy_end!) <= 30 ? "amber" : "ocean"}>{daysBetween(today, v.policy_end!)}</Badge></Td></tr>
            ))}
          </Table>
        </Card>
        <Card title="Sum insured vs latest valuation">
          <Table head={["Vehicle", "Sum insured", "Valuation", "Ratio", ""]} empty="All current policies are within 10% of the latest valuation.">
            {adequacy.map(({ v, a }) => (
              <tr key={v.id}><Td><VehLink id={v.id} reg={v.registration_no} /></Td><Td className="tabular-nums">{kes(v.sum_insured_minor)}</Td>
                <Td className="tabular-nums">{kes(v.valuation_minor)}</Td><Td className="tabular-nums">{a.ratioPct}%</Td>
                <Td><Badge tone="amber">{a.state === "under" ? "Under-insured" : "Over-insured"}</Badge></Td></tr>
            ))}
          </Table>
        </Card>
      </div>
      <Card title="Cover by vehicle">
        <Table head={["Vehicle", "Custodian", "Insurer", "Cover", "Ends", "Status"]} empty="No vehicles in your scope.">
          {vehicles.map((v) => (
            <tr key={v.id}><Td><VehLink id={v.id} reg={v.registration_no} /></Td><Td>{v.custodian_unit ?? "-"}</Td><Td>{v.insurer ?? "-"}</Td>
              <Td>{v.cover_type ? COVER_LABELS[v.cover_type] : "-"}</Td><Td>{fmtDate(v.policy_end)}</Td>
              <Td><Badge tone={COVER_STATE[v.cover].tone}>{COVER_STATE[v.cover].label}</Badge></Td></tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
type PolicyRow = { id: string; vehicle_id: string; registration_no: string; party_id: string | null; insurer: string; broker: string | null; policy_number: string; cover_type: string;
  usage_class: string; sum_insured_minor: string | null; basic_premium_minor: string; extensions_minor: string; levies_minor: string; stamp_duty_minor: string;
  total_premium_minor: string; excess_minor: string | null; extensions: string[]; start_date: string; end_date: string; certificate_number: string | null;
  status: string; cancelled_on: string | null; cancel_reason: string | null };

async function policiesFor(tx: Tx, ids: string[]) {
  return tx<PolicyRow[]>`
    SELECT p.id, p.vehicle_id, v.registration_no, p.party_id, p.insurer, p.broker, p.policy_number, p.cover_type, p.usage_class, p.sum_insured_minor::text,
           p.basic_premium_minor::text, p.extensions_minor::text, p.levies_minor::text, p.stamp_duty_minor::text, p.total_premium_minor::text,
           p.excess_minor::text, p.extensions, p.start_date::text, p.end_date::text, p.certificate_number, p.status, p.cancelled_on::text, p.cancel_reason
      FROM insurance_policies p JOIN vehicles v ON v.id = p.vehicle_id
     WHERE p.vehicle_id = ANY(${ids}::uuid[]) ORDER BY p.end_date DESC, v.registration_no`;
}

function PolicyFields({ vehicles, defaults, idp }: {
  vehicles: VehicleRow[]; idp: string;
  defaults?: Partial<{ vehicleId: string; insurer: string; broker: string; cover: string; usage: string; sumInsured: string; basic: string; ext: string;
    levies: string; stamp: string; excess: string; start: string; end: string; extensions: string[]; renews: string }>;
}) {
  const d = defaults ?? {};
  return (
    <>
      {d.vehicleId ? <input type="hidden" name="vehicleId" value={d.vehicleId} />
        : <Select label="Vehicle" name="vehicleId" id={`${idp}veh`} required placeholder="Choose..."
            options={vehicles.map((v) => ({ value: v.id, label: `${v.registration_no} · ${v.make} ${v.model}` }))} />}
      {d.renews && <input type="hidden" name="renewsPolicyId" value={d.renews} />}
      <PartySelect use="insurance_policies" label="Insurer" name="insurer" id={`${idp}ins`} required defaultValue={d.insurer} />
      <Field label="Broker / agent" name="broker" id={`${idp}brk`} defaultValue={d.broker} />
      <Field label="Policy number" name="policyNumber" id={`${idp}pno`} required />
      <Select label="Cover" name="coverType" id={`${idp}cov`} options={opts(COVER_LABELS)} defaultValue={d.cover ?? "comprehensive"} />
      <Select label="Usage" name="usageClass" id={`${idp}use`} options={opts(USAGE_LABELS)} defaultValue={d.usage ?? "private"} />
      <Field label="Sum insured (KES)" name="sumInsured" id={`${idp}si`} defaultValue={d.sumInsured} inputMode="decimal" hint="Not needed for third party only." />
      <Field label="Basic premium (KES)" name="basicPremium" id={`${idp}bp`} required defaultValue={d.basic} inputMode="decimal" />
      <Field label="Extensions (KES)" name="extensionsPremium" id={`${idp}ep`} defaultValue={d.ext} inputMode="decimal" />
      <Field label="Levies (KES)" name="levies" id={`${idp}lv`} defaultValue={d.levies} inputMode="decimal" hint="Training levy + PCF levy." />
      <Field label="Stamp duty (KES)" name="stampDuty" id={`${idp}sd`} defaultValue={d.stamp} inputMode="decimal" />
      <Field label="Excess (KES)" name="excess" id={`${idp}ex`} defaultValue={d.excess} inputMode="decimal" />
      <Field label="Start" name="startDate" id={`${idp}st`} type="date" required defaultValue={d.start} />
      <Field label="End" name="endDate" id={`${idp}en`} type="date" required defaultValue={d.end} />
      <Field label="Premium due by" name="premiumDueOn" id={`${idp}due`} type="date" defaultValue={d.start} hint="When the insurer expects payment." />
      <Field label="Certificate number" name="certificateNumber" id={`${idp}cert`} hint="Digital certificate (DMVIC) number." />
      <fieldset className="md:col-span-2 xl:col-span-3">
        <legend className={labelCls}>Extensions bought</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {EXTENSIONS.map((e) => (
            <label key={e} className="inline-flex items-center gap-1.5 text-sm">
              <input type="checkbox" name="extensions" value={e} defaultChecked={d.extensions?.includes(e)} className="accent-ocean" /> {EXTENSION_LABELS[e]}
            </label>
          ))}
        </div>
      </fieldset>
    </>
  );
}

export async function PoliciesSection() {
  const { ctx, run, today } = await ctxTx();
  if (!can(ctx.principal, "fleet.insurance.view")) return <NoAccess />;
  const canCreate = can(ctx.principal, "fleet.insurance.create");
  const { vehicles, policies } = await run(async (tx) => {
    const vehicles = await insuranceScope(tx, ctx, today);
    return { vehicles, policies: await policiesFor(tx, vehicles.map((v) => v.id)) };
  });
  return (
    <div className="space-y-5">
      <SectionIntro text="Every motor policy, current and past. A policy's financial terms are never edited: if something was recorded wrongly, cancel it and record the correct one, so the history stays true." />
      <Card title="Policies">
        <Table head={["Vehicle", "Insurer / policy", "Cover", "Period", "Sum insured", "Premium", "Status", ...(canCreate ? [""] : [])]} empty="No policies recorded.">
          {policies.map((p) => {
            const live = p.status === "in_force" && p.end_date >= today;
            return (
              <tr key={p.id}>
                <Td><VehLink id={p.vehicle_id} reg={p.registration_no} /></Td>
                <Td>{p.insurer}<div className="font-mono text-xs text-ink/60">{p.policy_number}{p.broker && ` · via ${p.broker}`}</div></Td>
                <Td>{COVER_LABELS[p.cover_type]}{p.extensions.length > 0 && <div className="text-xs text-ink/60">+ {p.extensions.map((e) => EXTENSION_LABELS[e as keyof typeof EXTENSION_LABELS]).join(", ")}</div>}</Td>
                <Td>{fmtDate(p.start_date)} - {fmtDate(p.end_date)}</Td>
                <Td className="tabular-nums">{kes(p.sum_insured_minor)}</Td>
                <Td className="tabular-nums">{kes(p.total_premium_minor)}
                  <div className="text-[11px] text-ink/60">basic {kes(p.basic_premium_minor)} · levies {kes(p.levies_minor)} · stamp {kes(p.stamp_duty_minor)}</div></Td>
                <Td>{p.status === "cancelled" ? <><Badge tone="grey">Cancelled</Badge><div className="text-xs text-ink/60">{fmtDate(p.cancelled_on)}: {p.cancel_reason}</div></>
                  : p.end_date < today ? <Badge tone="grey">Expired</Badge> : p.start_date > today ? <Badge tone="ocean">Starts {fmtDate(p.start_date)}</Badge>
                  : <Badge tone="mint">In force</Badge>}</Td>
                {canCreate && (
                  <Td>{live && (
                    <details>
                      <summary className={`${btnDanger} cursor-pointer list-none`}>Cancel</summary>
                      <ActionForm action={cancelPolicy.bind(null, p.id)} submitLabel="Cancel policy" submitClassName={btnDanger} className="mt-2 w-56 space-y-2"
                        confirm="Cancel this policy? It stays on record as cancelled.">
                        <Field label="Cancelled on" name="cancelledOn" id={`cx-d-${p.id}`} type="date" required defaultValue={today} />
                        <Field label="Reason" name="reason" id={`cx-r-${p.id}`} required />
                      </ActionForm>
                    </details>
                  )}</Td>
                )}
              </tr>
            );
          })}
        </Table>
      </Card>
      {canCreate && (
        <Card title="Record a policy">
          <ActionForm action={recordPolicy} submitLabel="Record policy" className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <PolicyFields vehicles={vehicles} idp="np-" defaults={{ start: today, end: addYear(today) }} />
          </ActionForm>
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function RenewalsSection() {
  const { ctx, run, today } = await ctxTx();
  if (!can(ctx.principal, "fleet.insurance.view")) return <NoAccess />;
  const canCreate = can(ctx.principal, "fleet.insurance.create");
  const { due, last, rates } = await run(async (tx) => {
    const vehicles = (await insuranceScope(tx, ctx, today)).filter((v) => !["disposed", "written_off", "stolen"].includes(v.status));
    const due = vehicles.filter((v) => v.cover !== "insured" || (v.policy_end && daysBetween(today, v.policy_end) <= RENEWAL_LOOKAHEAD_DAYS));
    const policies = await policiesFor(tx, due.map((v) => v.id));
    const last = new Map<string, PolicyRow>();
    for (const p of policies) if (p.status === "in_force" && !last.has(p.vehicle_id)) last.set(p.vehicle_id, p);
    return { due, last, rates: await approvedRates(tx, today) };
  });

  return (
    <div className="space-y-5">
      <SectionIntro text={`Vehicles whose cover ends within ${RENEWAL_LOOKAHEAD_DAYS} days or has lapsed. The expected premium uses the latest valuation as the sum insured and the approved premium rate for the vehicle's usage and cover, so you can check the insurer's renewal notice before paying.`}
        actions={<Link href="/fleet/insurance?tab=rates" className={btnMint}>Premium rates</Link>} />
      {due.length === 0 && <Card><p className="text-sm text-ink/70">No renewals due in the next {RENEWAL_LOOKAHEAD_DAYS} days.</p></Card>}
      {due.map((v) => {
        const prev = last.get(v.id);
        const cover = (prev?.cover_type ?? "comprehensive") as CoverType;
        const rate = rates.get(rateCode(v.usage_class as UsageClass, cover));
        const sumInsured = v.valuation_minor ? BigInt(v.valuation_minor) : null;
        const extensions = prev?.extensions ?? [];
        const quote = rate ? expectedPremium(rate.params, sumInsured, extensions) : null;
        const prevTotal = prev ? BigInt(prev.total_premium_minor) : null;
        const change = quote && prevTotal && prevTotal > 0n ? Number(((quote.total - prevTotal) * 1000n) / prevTotal) / 10 : null;
        const start = prev && prev.end_date >= today ? addDays(prev.end_date, 1) : today;
        const days = v.policy_end ? daysBetween(today, v.policy_end) : null;
        return (
          <Card key={v.id}>
            <div className="mb-3 flex flex-wrap items-center gap-3">
              <VehLink id={v.id} reg={v.registration_no} />
              <span className="text-sm text-ink/70">{v.make} {v.model} · {v.year_of_manufacture} · {USAGE_LABELS[v.usage_class]}</span>
              <Badge tone={COVER_STATE[v.cover].tone}>{COVER_STATE[v.cover].label}{days != null && ` · ${days} days`}</Badge>
              {prev && <span className="ml-auto text-sm text-ink/70">Last: {prev.insurer}, {COVER_LABELS[prev.cover_type]}, to {fmtDate(prev.end_date)}</span>}
            </div>
            <div className="grid gap-5 lg:grid-cols-[1fr_1.2fr]">
              <dl className="grid grid-cols-[170px_1fr] gap-y-1.5 text-sm">
                <dt className="font-bold text-ocean/70">Latest valuation</dt><dd>{kes(v.valuation_minor)} {v.valuation_date && <span className="text-xs text-ink/60">({fmtDate(v.valuation_date)})</span>}</dd>
                <dt className="font-bold text-ocean/70">Last sum insured</dt><dd>{kes(prev?.sum_insured_minor)}</dd>
                <dt className="font-bold text-ocean/70">Last premium</dt><dd>{kes(prev?.total_premium_minor)}</dd>
                <dt className="font-bold text-ocean/70">Rate used</dt>
                <dd>{rate ? <>{rate.name} v{rate.version} <span className="text-xs text-ink/60">({rate.source_reference})</span></>
                  : <span className="font-semibold text-amber-800">No approved rate for {USAGE_LABELS[v.usage_class]} {COVER_LABELS[cover]}. Add one under Premium rates.</span>}</dd>
              </dl>
              {quote && (
                <div>
                  <Table head={["Expected premium", "Basis", "KES"]}>
                    {quote.lines.map((l) => (
                      <tr key={l.code}><Td className="font-semibold">{l.label}</Td><Td className="text-xs text-ink/70">{l.basis}</Td>
                        <Td className="text-right tabular-nums">{kes(l.amount).replace("KES ", "")}</Td></tr>
                    ))}
                    <tr className="bg-ice"><Td className="font-black text-ocean">Total</Td>
                      <Td className="text-xs">{change != null && `${change > 0 ? "+" : ""}${change}% vs last year`}</Td>
                      <Td className="text-right font-black tabular-nums text-ocean">{kes(quote.total).replace("KES ", "")}</Td></tr>
                  </Table>
                  {quote.warnings.map((w) => <p key={w} className="mt-2 text-xs font-semibold text-amber-800">{w}</p>)}
                </div>
              )}
            </div>
            {canCreate && (
              <details className="mt-4">
                <summary className="cursor-pointer text-sm font-bold text-ocean">Record the renewal</summary>
                <p className="mt-2 text-xs text-ink/60">Pre-filled with the expected premium. Enter the figures on the insurer&apos;s debit note if they differ.</p>
                <ActionForm action={recordPolicy} submitLabel="Record renewal" className="mt-3 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                  <PolicyFields vehicles={[]} idp={`rn-${v.id}-`} defaults={{
                    vehicleId: v.id, insurer: prev?.party_id ?? undefined, broker: prev?.broker ?? undefined, cover, usage: v.usage_class,
                    sumInsured: toMoneyInput(cover === "tpo" ? null : v.valuation_minor), basic: quote ? toMoneyInput(quote.basic.toString()) : "",
                    ext: quote ? toMoneyInput(quote.extensionsTotal.toString()) : "", levies: quote ? toMoneyInput((quote.trainingLevy + quote.pcfLevy).toString()) : "",
                    stamp: quote ? toMoneyInput(quote.stampDuty.toString()) : "", excess: toMoneyInput(prev?.excess_minor),
                    start, end: addYear(start), extensions, renews: prev?.id,
                  }} />
                </ActionForm>
              </details>
            )}
          </Card>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function ClaimsSection() {
  const { ctx, run, today } = await ctxTx();
  if (!can(ctx.principal, "fleet.insurance.view")) return <NoAccess />;
  const canReport = can(ctx.principal, "fleet.claim.create");
  const { claims, reportable } = await run(async (tx) => {
    const vehicles = await insuranceScope(tx, ctx, today);
    const claims = await tx<{ id: string; claim_no: string; vehicle_id: string; registration_no: string; incident_type: string; incident_at: Date;
      location: string; status: string; estimate_minor: string | null; offer_minor: string | null; settled_minor: string | null; insurer: string;
      documents: string[]; reporter: string | null }[]>`
      SELECT c.id, c.claim_no, c.vehicle_id, v.registration_no, c.incident_type, c.incident_at, c.location, c.status, c.estimate_minor::text,
             c.offer_minor::text, c.settled_minor::text, p.insurer, c.documents, u.display_name AS reporter
        FROM insurance_claims c JOIN vehicles v ON v.id = c.vehicle_id JOIN insurance_policies p ON p.id = c.policy_id
        LEFT JOIN users u ON u.id = c.reported_by
       WHERE c.vehicle_id = ANY(${vehicles.map((x) => x.id)}::uuid[]) ORDER BY c.incident_at DESC`;
    const reportable = canReport ? await loadVehicles(tx, ctx.principal, today, { permission: "fleet.claim.create" }) : [];
    return { claims, reportable };
  });
  const open = claims.filter((c) => !["settled", "rejected", "withdrawn"].includes(c.status));
  const nowLocal = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 16);
  return (
    <div className="space-y-5">
      <SectionIntro text="From incident to settlement: report the claim, submit it to the insurer with the documents, record the assessment and the offer. Accepting an offer (signing the discharge voucher) needs a second, authorised person. Every step is kept." />
      <Card title={`Claims (${open.length} open)`}>
        <Table head={["Claim", "Vehicle", "Incident", "Date", "Insurer", "Claimed", "Offer / settled", "Status"]} empty="No claims.">
          {claims.map((c) => (
            <tr key={c.id}>
              <Td><Link href={`/fleet/claims/${c.id}`} className="font-black text-ocean underline-offset-2 hover:underline">{c.claim_no}</Link></Td>
              <Td><VehLink id={c.vehicle_id} reg={c.registration_no} /></Td>
              <Td>{INCIDENT_TYPES[c.incident_type]}<div className="text-xs text-ink/60">{c.location}</div></Td>
              <Td>{fmtDate(c.incident_at)}</Td><Td>{c.insurer}</Td>
              <Td className="tabular-nums">{kes(c.estimate_minor)}</Td>
              <Td className="tabular-nums">{c.settled_minor ? kes(c.settled_minor) : kes(c.offer_minor)}</Td>
              <Td><Badge tone={CLAIM_STATUS[c.status].tone}>{CLAIM_STATUS[c.status].label}</Badge></Td>
            </tr>
          ))}
        </Table>
      </Card>
      {canReport && (
        <Card title="Report a claim">
          <p className="mb-3 text-sm text-ink/70">Report as soon as possible: insurers usually need notice within days, and accidents must also be reported to the police for an abstract.
            Do not admit liability or agree repairs before the insurer approves them.</p>
          <ActionForm action={reportClaim} submitLabel="Report claim" className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <Select label="Vehicle" name="vehicleId" id="rc-veh" required placeholder="Choose..."
              options={reportable.map((v) => ({ value: v.id, label: `${v.registration_no} · ${v.make} ${v.model}` }))} />
            <Select label="What happened" name="incidentType" id="rc-type" options={opts(INCIDENT_TYPES)} defaultValue="own_damage" />
            <Field label="Date and time (Nairobi)" name="incidentAt" id="rc-at" type="datetime-local" required max={nowLocal} />
            <Field label="Where" name="location" id="rc-loc" required placeholder="e.g. Murang'a-Sagana road near Kenol" />
            <Field label="Driver" name="driverName" id="rc-drv" />
            <Field label="Estimated loss (KES)" name="estimate" id="rc-est" inputMode="decimal" />
            <Field label="Police station" name="policeStation" id="rc-ps" />
            <Field label="Police abstract / OB number" name="policeAbstractNo" id="rc-ob" />
            <label className="inline-flex items-center gap-2 self-end pb-2 text-sm font-semibold"><input type="checkbox" name="totalLoss" className="accent-ocean" /> Possible total loss</label>
            <div className="md:col-span-2 xl:col-span-3">
              <label className={labelCls} htmlFor="rc-desc">Description</label>
              <textarea id="rc-desc" name="description" required rows={3} className={inputCls} placeholder="What happened, damage, any third parties or injuries" />
            </div>
            <fieldset className="md:col-span-2 xl:col-span-3">
              <legend className={labelCls}>Documents already in hand</legend>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {Object.entries(CLAIM_DOCUMENTS).map(([k, label]) => (
                  <label key={k} className="inline-flex items-center gap-1.5 text-sm"><input type="checkbox" name="documents" value={k} className="accent-ocean" /> {label}</label>
                ))}
              </div>
            </fieldset>
          </ActionForm>
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function RatesSection() {
  const { ctx, run, today } = await ctxTx();
  if (!can(ctx.principal, "fleet.insurance.view")) return <NoAccess />;
  const canDraft = can(ctx.principal, "fleet.insurance.configure");
  const canApprove = can(ctx.principal, "fleet.insurance.approve");
  const rows = await run((tx) => tx<(Rate & { status: string; valid_to: string | null; created_by: string; maker: string | null; decider: string | null; notes: string | null })[]>`
    SELECT r.id, r.code, r.name, r.version, r.valid_from::text, r.valid_to::text, r.source_reference, r.params, r.status, r.created_by, r.notes,
           m.display_name AS maker, d.display_name AS decider
      FROM policy_rules r LEFT JOIN users m ON m.id = r.created_by LEFT JOIN users d ON d.id = r.decided_by
     WHERE r.kind = 'insurance_rate' AND r.status IN ('approved','draft') ORDER BY r.code, r.version DESC`);
  const pct = (bp: number | null) => (bp == null ? "-" : `${bpToPercent(bp)}%`);
  const describe = (p: InsuranceRateParams) => p.cover === "tpo" ? `${kes(p.fixed_premium_minor)} fixed` : `${pct(p.rate_bp)}${p.minimum_premium_minor ? `, min ${kes(p.minimum_premium_minor)}` : ""}`;
  const ext = (p: InsuranceRateParams) => Object.entries(p.extensions).map(([k, r]) =>
    `${EXTENSION_LABELS[k as keyof typeof EXTENSION_LABELS]}: ${r!.fixed_minor ? kes(r!.fixed_minor) : pct(r!.rate_bp)}${r!.min_minor ? ` (min ${kes(r!.min_minor)})` : ""}`).join("; ") || "-";
  return (
    <div className="space-y-5">
      <SectionIntro text="The rates renewals are priced with: basic rate and minimum premium per usage and cover, extension rates, and the statutory levies and stamp duty. Rates differ by insurer and change over time, so each version cites its source and takes effect only after a second person approves it." />
      <Card title="Rate versions">
        <Table head={["Rate", "Version", "Basic premium", "Extensions", "Levies & stamp duty", "Effective", "Source", "Status"]} empty="No premium rates yet. Draft one below.">
          {rows.map((r) => (
            <tr key={r.id}>
              <Td className="font-bold text-ocean">{r.name}</Td><Td>v{r.version}</Td><Td>{describe(r.params)}</Td>
              <Td className="max-w-xs text-xs">{ext(r.params)}</Td>
              <Td className="text-xs">Training {pct(r.params.training_levy_bp)} · PCF {pct(r.params.pcf_levy_bp)} · Stamp {kes(r.params.stamp_duty_minor)}</Td>
              <Td>{fmtDate(r.valid_from)}{r.valid_to && <> - {fmtDate(r.valid_to)}</>}</Td>
              <Td className="max-w-[200px] text-xs">{r.source_reference}{r.notes && <div className="text-ink/60">{r.notes}</div>}</Td>
              <Td>
                {r.status === "approved" ? <><Badge tone={r.valid_to ? "grey" : "mint"}>{r.valid_to ? "Superseded" : "Approved"}</Badge>
                  <div className="text-[11px] text-ink/60">{r.maker} → {r.decider}</div></> : (
                  <div className="space-y-1">
                    <Badge tone="amber">Awaiting approval</Badge>
                    <div className="text-[11px] text-ink/60">Drafted by {r.maker}</div>
                    <div className="flex flex-wrap gap-1">
                      {canApprove && r.created_by !== ctx.user.id && <>
                        <ActionForm action={decideRate.bind(null, r.id, "approve")} submitLabel="Approve" submitClassName={btnMint} className="inline-flex" />
                        <ActionForm action={decideRate.bind(null, r.id, "reject")} submitLabel="Reject" submitClassName={btnDanger} className="inline-flex" />
                      </>}
                      {r.created_by === ctx.user.id && <ActionForm action={withdrawRate.bind(null, r.id)} submitLabel="Withdraw" submitClassName={btnDanger} className="inline-flex" />}
                    </div>
                  </div>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      </Card>
      {canDraft && (
        <Card title="Draft a rate version">
          <ActionForm action={draftRate} submitLabel="Draft version" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <Select label="Usage" name="usage" id="rt-use" options={opts(USAGE_LABELS)} defaultValue="private" />
            <Select label="Cover" name="cover" id="rt-cov" options={opts(COVER_LABELS)} defaultValue="comprehensive" />
            <Field label="Effective from" name="validFrom" id="rt-from" type="date" required defaultValue={today} />
            <Field label="Source" name="sourceReference" id="rt-src" required placeholder="e.g. Insurer quotation ref., IRA levy notice" />
            <Field label="Basic rate (% of sum insured)" name="rate" id="rt-rate" placeholder="e.g. 4" hint="Comprehensive and TPFT." />
            <Field label="Minimum premium (KES)" name="minimumPremium" id="rt-min" inputMode="decimal" />
            <Field label="Fixed premium (KES)" name="fixedPremium" id="rt-fixed" inputMode="decimal" hint="Third party only." />
            <Field label="Stamp duty (KES)" name="stampDuty" id="rt-stamp" inputMode="decimal" />
            <Field label="Training levy (%)" name="trainingLevy" id="rt-tl" placeholder="e.g. 0.2" />
            <Field label="PCF levy (%)" name="pcfLevy" id="rt-pcf" placeholder="e.g. 0.25" />
            <Field label="Notes" name="notes" id="rt-notes" className="md:col-span-2" />
            <fieldset className="md:col-span-2 xl:col-span-4">
              <legend className={labelCls}>Extensions (leave blank if not offered)</legend>
              <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                {EXTENSIONS.map((e) => (
                  <div key={e} className="rounded-xl border border-ice-200 p-2">
                    <p className="mb-1 text-xs font-bold text-ocean">{EXTENSION_LABELS[e]}</p>
                    <div className="grid grid-cols-3 gap-1">
                      <input name={`ext_${e}_rate`} aria-label={`${EXTENSION_LABELS[e]} rate %`} placeholder="Rate %" className={inputCls} />
                      <input name={`ext_${e}_min`} aria-label={`${EXTENSION_LABELS[e]} minimum KES`} placeholder="Min KES" className={inputCls} />
                      <input name={`ext_${e}_fixed`} aria-label={`${EXTENSION_LABELS[e]} fixed KES`} placeholder="Fixed KES" className={inputCls} />
                    </div>
                  </div>
                ))}
              </div>
            </fieldset>
          </ActionForm>
        </Card>
      )}
    </div>
  );
}
