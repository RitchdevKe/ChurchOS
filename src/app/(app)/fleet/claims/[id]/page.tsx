import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Check } from "lucide-react";
import { can } from "@/lib/rbac/authz";
import { loadVehicles } from "@/lib/fleet/queries";
import {
  CLAIM_ACTION_LABEL, CLAIM_DOCUMENTS, CLAIM_STATUS, CLAIM_STEPS, CLAIM_TRANSITIONS, COVER_LABELS, INCIDENT_TYPES, kes, requiredDocuments,
} from "@/lib/fleet/catalog";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, btnDanger, btnPrimary, fmtDate, fmtDateTime } from "@/components/ui";
import { advanceClaim, updateClaimDocuments } from "../../insurance-actions";
import { ctxTx } from "../../_sections/Fleet";

export const metadata = { title: "Claim · Fleet & Logistics" };
const UUID = /^[0-9a-f-]{36}$/i;

type Claim = {
  id: string; claim_no: string; vehicle_id: string; incident_type: string; incident_at: Date; location: string; description: string;
  driver_name: string | null; police_station: string | null; police_abstract_no: string | null; insurer_claim_ref: string | null;
  estimate_minor: string | null; assessed_minor: string | null; offer_minor: string | null; excess_minor: string | null; settled_minor: string | null;
  total_loss: boolean; documents: string[]; status: string; reported_by: string; reported_at: Date; reporter: string | null; accepter: string | null;
  accepted_at: Date | null; insurer: string; policy_number: string; cover_type: string; policy_excess: string | null;
};

export default async function ClaimPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const { ctx, run, today } = await ctxTx();
  const p = ctx.principal;
  if (!can(p, "fleet.insurance.view")) return <NoAccess />;
  const data = await run(async (tx) => {
    const [c] = await tx<Claim[]>`
      SELECT c.id, c.claim_no, c.vehicle_id, c.incident_type, c.incident_at, c.location, c.description, c.driver_name, c.police_station,
             c.police_abstract_no, c.insurer_claim_ref, c.estimate_minor::text, c.assessed_minor::text, c.offer_minor::text, c.excess_minor::text,
             c.settled_minor::text, c.total_loss, c.documents, c.status, c.reported_by, c.reported_at, r.display_name AS reporter,
             a.display_name AS accepter, c.accepted_at, pol.insurer, pol.policy_number, pol.cover_type, pol.excess_minor::text AS policy_excess
        FROM insurance_claims c JOIN insurance_policies pol ON pol.id = c.policy_id
        LEFT JOIN users r ON r.id = c.reported_by LEFT JOIN users a ON a.id = c.accepted_by
       WHERE c.id = ${id}`;
    if (!c) return null;
    // Scope: the claim's vehicle must be visible to this user.
    const [v] = await loadVehicles(tx, p, today, { id: c.vehicle_id, permission: "fleet.insurance.view" });
    if (!v) return null;
    const events = await tx<{ id: string; from_status: string | null; to_status: string; amount_minor: string | null; note: string | null; actor: string | null; occurred_at: Date }[]>`
      SELECT e.id::text, e.from_status, e.to_status, e.amount_minor::text, e.note, u.display_name AS actor, e.occurred_at
        FROM claim_events e LEFT JOIN users u ON u.id = e.actor_user_id WHERE e.claim_id = ${id} ORDER BY e.id`;
    return { c, v, events };
  });
  if (!data) return <NoAccess />;
  const { c, v, events } = data;
  const unit = { orgUnitId: v.custodian_unit_id };
  const canWork = can(p, "fleet.claim.create", unit);
  const canAccept = can(p, "fleet.claim.approve", unit) && c.reported_by !== ctx.user.id;
  const next = CLAIM_TRANSITIONS[c.status] ?? [];
  const required = requiredDocuments(c.incident_type, c.total_loss);
  const missing = required.filter((d) => !c.documents.includes(d));
  const closed = ["settled", "rejected", "withdrawn"].includes(c.status);
  const step = CLAIM_STATUS[c.status].step;

  const facts: [string, React.ReactNode][] = [
    ["Vehicle", <Link key="v" href={`/fleet/vehicles/${v.id}`} className="font-bold text-ocean underline">{v.registration_no} · {v.make} {v.model}</Link>],
    ["Policy", `${c.insurer} · ${c.policy_number} · ${COVER_LABELS[c.cover_type]}`],
    ["Insurer's claim ref.", c.insurer_claim_ref ?? "-"],
    ["Incident", `${INCIDENT_TYPES[c.incident_type]}${c.total_loss ? " (possible total loss)" : ""}`],
    ["When / where", `${fmtDateTime(c.incident_at, ctx.tenant.timezone)} · ${c.location}`],
    ["Driver", c.driver_name ?? "-"],
    ["Police", [c.police_station, c.police_abstract_no].filter(Boolean).join(" · ") || "-"],
    ["Reported", `${fmtDateTime(c.reported_at, ctx.tenant.timezone)} by ${c.reporter ?? "-"}`],
    ["Estimate / assessed", `${kes(c.estimate_minor)} / ${kes(c.assessed_minor)}`],
    ["Offer / excess", `${kes(c.offer_minor)} / ${kes(c.excess_minor ?? c.policy_excess)}`],
    ["Settled", c.settled_minor ? kes(c.settled_minor) : "-"],
    ["Offer accepted by", c.accepter ? `${c.accepter} on ${fmtDate(c.accepted_at)}` : "-"],
  ];

  return (
    <div className="space-y-5">
      <Link href="/fleet/insurance?tab=claims" className="inline-flex items-center gap-1 text-sm font-bold text-ocean hover:underline"><ArrowLeft className="h-4 w-4" /> Claims</Link>
      <header className="rounded-2xl border-2 border-ocean bg-gradient-to-br from-ocean-900 via-ocean to-ocean-700 px-6 py-5 text-white shadow-md shadow-ocean/20">
        <p className="text-xs font-extrabold uppercase tracking-[0.18em] text-mint">Fleet &amp; Logistics › Insurance › Claim</p>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h1 className="text-3xl font-black tracking-tight">{c.claim_no}</h1>
          <Badge tone={CLAIM_STATUS[c.status].tone}>{CLAIM_STATUS[c.status].label}</Badge>
        </div>
        <p className="text-sm text-ice/85">{v.registration_no} · {INCIDENT_TYPES[c.incident_type]} · {fmtDate(c.incident_at)}</p>
      </header>

      <ol className="grid grid-cols-3 gap-2 md:grid-cols-6" aria-label="Claim progress">
        {CLAIM_STEPS.map((s, i) => {
          const done = !["rejected", "withdrawn"].includes(c.status) && step > i + 1 || c.status === "settled";
          const current = c.status === s;
          return (
            <li key={s} aria-current={current ? "step" : undefined}
              className={`flex items-center gap-2 rounded-xl border-2 px-3 py-2 text-xs font-bold ${current ? "border-ocean bg-ocean text-white" : done ? "border-mint bg-mint/15 text-ocean-900" : "border-ocean/10 bg-white text-ink/50"}`}>
              {done ? <Check className="h-4 w-4" /> : <span className="tabular-nums">{i + 1}</span>} {CLAIM_STATUS[s].label}
            </li>
          );
        })}
      </ol>

      <div className="grid gap-5 xl:grid-cols-[1.2fr_1fr]">
        <Card title="Claim">
          <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[170px_1fr]">
            {facts.map(([k, val]) => <div key={k} className="contents"><dt className="font-bold text-ocean/70">{k}</dt><dd>{val}</dd></div>)}
          </dl>
          <p className="mt-3 whitespace-pre-wrap rounded-xl bg-ice p-3 text-sm">{c.description}</p>
        </Card>
        <Card title="Documents">
          {missing.length > 0 && !closed && <p className="mb-2 text-sm font-semibold text-amber-800">{missing.length} usually-required document(s) still missing.</p>}
          <ActionForm action={updateClaimDocuments.bind(null, c.id)} submitLabel="Save checklist" resetOnSuccess={false} readOnly={!canWork || closed} className="space-y-3">
            <fieldset disabled={!canWork || closed} className="space-y-1.5">
              <legend className="sr-only">Documents received</legend>
              {Object.entries(CLAIM_DOCUMENTS).map(([k, label]) => (
                <label key={k} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="documents" value={k} defaultChecked={c.documents.includes(k)} className="accent-ocean" />
                  {label} {required.includes(k) && <span className="text-[10px] font-bold uppercase text-ocean/60">usually required</span>}
                </label>
              ))}
            </fieldset>
          </ActionForm>
        </Card>
      </div>

      {!closed && (canWork || canAccept) && (
        <Card title="Next step">
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {next.map((to) => {
              if (to === "accepted" && !canAccept) {
                return (
                  <div key={to} className="rounded-xl border-2 border-dashed border-ocean/20 p-3 text-sm text-ink/70">
                    <p className="font-bold text-ocean">{CLAIM_ACTION_LABEL[to]}</p>
                    <p>{c.reported_by === ctx.user.id ? "You reported this claim, so another authorised person must accept the offer." : "Needs a person who may accept claim settlements."}</p>
                  </div>
                );
              }
              if (to !== "accepted" && !canWork) return null;
              const danger = to === "rejected" || to === "withdrawn";
              return (
                <div key={to} className="rounded-xl border-2 border-ocean/10 p-3">
                  <p className="mb-2 font-bold text-ocean">{CLAIM_ACTION_LABEL[to]}</p>
                  <ActionForm action={advanceClaim.bind(null, c.id, to)} submitLabel={CLAIM_ACTION_LABEL[to]} submitClassName={danger ? btnDanger : btnPrimary}
                    className="space-y-2" confirm={to === "accepted" ? `Accept ${kes(c.offer_minor)} in settlement of ${c.claim_no}?` : danger ? "Close this claim? Closed claims cannot be reopened." : undefined}>
                    {to === "submitted" && <Field label="Insurer's claim reference" name="insurerClaimRef" id={`f-${to}-ref`} defaultValue={c.insurer_claim_ref ?? ""} />}
                    {to === "assessed" && <Field label="Assessed amount (KES)" name="amount" id={`f-${to}-amt`} required inputMode="decimal" />}
                    {to === "offer_received" && <>
                      <Field label="Offer amount (KES)" name="amount" id={`f-${to}-amt`} required inputMode="decimal" />
                      <Field label="Excess applied (KES)" name="excess" id={`f-${to}-ex`} inputMode="decimal" />
                    </>}
                    {to === "settled" && <Field label="Amount received (KES)" name="amount" id={`f-${to}-amt`} required inputMode="decimal" defaultValue={c.offer_minor ? String(Number(c.offer_minor) / 100) : ""} />}
                    <Field label={danger ? "Reason" : "Note"} name="note" id={`f-${to}-note`} required={danger} />
                  </ActionForm>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      <Card title="History">
        <ol className="space-y-3 border-l-2 border-mint pl-4">
          {events.map((e) => (
            <li key={e.id} className="text-sm">
              <p className="font-bold text-ocean">{CLAIM_STATUS[e.to_status]?.label ?? e.to_status}{e.amount_minor && ` · ${kes(e.amount_minor)}`}</p>
              <p className="text-xs text-ink/60">{fmtDateTime(e.occurred_at, ctx.tenant.timezone)} · {e.actor ?? "-"}</p>
              {e.note && <p className="text-ink/80">{e.note}</p>}
            </li>
          ))}
        </ol>
      </Card>
    </div>
  );
}
