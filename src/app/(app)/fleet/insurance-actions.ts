"use server";

import { z } from "zod";
import { settingsAction as fleetAction } from "@/lib/settings/run";
import { UserError } from "@/lib/actions-util";
import { chosenParty } from "@/lib/registration-registers";
import { audit } from "@/lib/audit/log";
import { assertCan, assertNotMaker } from "@/lib/rbac/authz";
import { parseMoneyToMinor, parsePercentToBp } from "@/lib/settings/guards";
import { CLAIM_DOCUMENTS, CLAIM_STATUS, CLAIM_TRANSITIONS, COVER_LABELS, USAGE_LABELS, kes } from "@/lib/fleet/catalog";
import { PAYMENT_METHODS } from "@/lib/fleet/premiums";
import { todayIn } from "@/lib/fleet/queries";
import { EXTENSIONS, rateCode, type ExtensionRate, type InsuranceRateParams } from "@/lib/fleet/premium";
import type { ActionResult } from "@/components/ActionForm";
import type { Tx } from "@/lib/db";

const PATHS = ["/fleet", "/fleet/insurance"];
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A valid date is required.");
const optText = (max: number) => z.string().trim().max(max).default("").transform((s) => s || null);
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

function amount(label: string, v: string, required = false): bigint | null {
  let m: bigint | null;
  try { m = parseMoneyToMinor(v); } catch { throw new UserError(`${label}: an amount must be a positive number with at most 2 decimals.`); }
  if (required && m === null) throw new UserError(`${label} is required.`);
  return m;
}
function percent(label: string, v: string): number {
  try { return parsePercentToBp(v || "0"); } catch (e) { throw new UserError(`${label}: ${(e as Error).message}`); }
}

/** The custodian unit of a vehicle today, for scope checks. */
async function custodianUnit(tx: Tx, vehicleId: string) {
  const [r] = await tx<{ registration_no: string; org_unit_id: string | null }[]>`
    SELECT v.registration_no, c.org_unit_id FROM vehicles v
      LEFT JOIN vehicle_custodians c ON c.vehicle_id = v.id AND c.valid_to IS NULL
     WHERE v.id = ${vehicleId}`;
  if (!r) throw new UserError("A vehicle with that id does not exist.");
  return r;
}

// ---------------------------------------------------------------------------
// Policies
// ---------------------------------------------------------------------------
export async function recordPolicy(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = z.object({
    vehicleId: z.string().uuid("Choose a vehicle."),
    insurer: z.string({ error: "Choose a registered organisation." }).min(1, "Choose a registered organisation."),
    broker: optText(120),
    policyNumber: z.string().trim().min(2, "A policy number is required.").max(60),
    coverType: z.enum(["comprehensive", "tpft", "tpo"]),
    usageClass: z.enum(["private", "commercial", "psv"]),
    startDate: date, endDate: date, premiumDueOn: date.optional().or(z.literal("").transform(() => undefined)),
    certificateNumber: optText(60),
    renewsPolicyId: z.string().uuid().optional().or(z.literal("").transform(() => undefined)),
    notes: optText(500),
  }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  const extensions = form.getAll("extensions").map(String).filter((e) => (EXTENSIONS as readonly string[]).includes(e));
  return fleetAction("fleet.insurance.create", PATHS, async (ctx, tx) => {
    const sumInsured = amount("Sum insured", str(form, "sumInsured"), v.coverType !== "tpo");
    const basic = amount("Basic premium", str(form, "basicPremium"), true)!;
    const ext = amount("Extensions", str(form, "extensionsPremium")) ?? 0n;
    const levies = amount("Levies", str(form, "levies")) ?? 0n;
    const stamp = amount("Stamp duty", str(form, "stampDuty")) ?? 0n;
    const excess = amount("Excess", str(form, "excess"));
    if (v.endDate <= v.startDate) throw new UserError("A policy must end after it starts.");
    const due = v.premiumDueOn ?? v.startDate;
    if (due > v.endDate || (Date.parse(v.startDate) - Date.parse(due)) / 86400_000 > 90) throw new UserError("The premium must be due between 90 days before the cover starts and the day it ends.");
    const veh = await custodianUnit(tx, v.vehicleId);
    const insurer = await chosenParty(tx, "insurance_policies", v.insurer);
    if (v.renewsPolicyId) {
      const [prev] = await tx`SELECT 1 FROM insurance_policies WHERE id = ${v.renewsPolicyId} AND vehicle_id = ${v.vehicleId}`;
      if (!prev) throw new UserError("The policy being renewed belongs to a different vehicle.");
    }
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO insurance_policies (tenant_id, vehicle_id, party_id, insurer, broker, policy_number, cover_type, usage_class, sum_insured_minor,
                                      basic_premium_minor, extensions_minor, levies_minor, stamp_duty_minor, excess_minor, extensions,
                                      start_date, end_date, premium_due_on, certificate_number, renews_policy_id, notes, created_by)
      VALUES (app_tenant_id(), ${v.vehicleId}, ${insurer.id}, ${insurer.name}, ${v.broker}, ${v.policyNumber}, ${v.coverType}, ${v.usageClass},
              ${sumInsured?.toString() ?? null}, ${basic.toString()}, ${ext.toString()}, ${levies.toString()}, ${stamp.toString()},
              ${excess?.toString() ?? null}, ${extensions}, ${v.startDate}, ${v.endDate}, ${due}, ${v.certificateNumber}, ${v.renewsPolicyId ?? null},
              ${v.notes}, ${ctx.user.id})
      RETURNING id`;
    await audit(tx, { action: v.renewsPolicyId ? "fleet.insurance.renew" : "fleet.insurance.record", entityType: "insurance_policies",
      entityId: row.id, actorUserId: ctx.user.id, details: { vehicle_id: v.vehicleId, insurer: insurer.name, policy_number: v.policyNumber,
        cover: v.coverType, start: v.startDate, end: v.endDate, total_minor: (basic + ext + levies + stamp).toString() } });
    return `${COVER_LABELS[v.coverType]} cover recorded for ${veh.registration_no} until ${v.endDate}.`;
  });
}

export async function cancelPolicy(policyId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = z.object({ cancelledOn: date, reason: z.string().trim().min(3, "A reason is required.").max(300) })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  return fleetAction("fleet.insurance.create", PATHS, async (ctx, tx) => {
    const r = await tx<{ policy_number: string }[]>`
      UPDATE insurance_policies SET status = 'cancelled', cancelled_on = ${v.cancelledOn}, cancel_reason = ${v.reason}
       WHERE id = ${policyId} AND status = 'in_force' RETURNING policy_number`;
    if (!r.length) throw new UserError("Only a policy in force can be cancelled.");
    await audit(tx, { action: "fleet.insurance.cancel", entityType: "insurance_policies", entityId: policyId, actorUserId: ctx.user.id,
      details: { cancelled_on: v.cancelledOn, reason: v.reason } });
    return `Policy ${r[0].policy_number} cancelled.`;
  });
}

/** The policy with its vehicle's custodian, locked, for a payment. */
async function payablePolicy(tx: Tx, policyId: string) {
  const [p] = await tx<{ id: string; policy_number: string; status: string; total: string; paid: string; org_unit_id: string | null }[]>`
    SELECT p.id, p.policy_number, p.status, p.total_premium_minor::text AS total,
           coalesce((SELECT sum(x.amount_minor) FROM insurance_payments x WHERE x.policy_id = p.id AND x.voided_at IS NULL), 0)::text AS paid,
           (SELECT c.org_unit_id FROM vehicle_custodians c WHERE c.vehicle_id = p.vehicle_id AND c.valid_to IS NULL) AS org_unit_id
      FROM insurance_policies p WHERE p.id = ${policyId} FOR UPDATE OF p`;
  if (!p) throw new UserError("That policy does not exist.");
  return p;
}

/** Record a premium payment already made to the insurer. */
export async function recordPremiumPayment(policyId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = z.object({
    paidOn: date, method: z.enum(Object.keys(PAYMENT_METHODS) as [string, ...string[]]),
    reference: z.string().trim().min(2, "A reference or receipt number is required.").max(80), notes: optText(300),
  }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  return fleetAction("fleet.insurance.create", PATHS, async (ctx, tx) => {
    const amt = amount("Amount", str(form, "amount"), true)!;
    if (amt <= 0n) throw new UserError("The amount must be more than zero.");
    if (v.paidOn > todayIn(ctx.tenant.timezone)) throw new UserError("Record a payment once it has been made; the date cannot be in the future.");
    const p = await payablePolicy(tx, policyId);
    assertCan(ctx.principal, "fleet.insurance.create", { orgUnitId: p.org_unit_id });
    if (p.status !== "in_force") throw new UserError("A cancelled policy takes no more payments.");
    const left = BigInt(p.total) - BigInt(p.paid);
    if (amt > left) throw new UserError(left === 0n ? "This premium is already paid in full." : `That is more than the balance of ${kes(left)}.`);
    const [dup] = await tx`SELECT 1 FROM insurance_payments WHERE policy_id = ${policyId} AND method = ${v.method} AND lower(reference) = lower(${v.reference}) AND voided_at IS NULL`;
    if (dup) throw new UserError(`Reference ${v.reference} is already recorded for this policy.`);
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO insurance_payments (tenant_id, policy_id, paid_on, amount_minor, method, reference, notes, created_by)
      VALUES (app_tenant_id(), ${policyId}, ${v.paidOn}, ${amt.toString()}, ${v.method}, ${v.reference}, ${v.notes}, ${ctx.user.id}) RETURNING id`;
    await audit(tx, { action: "fleet.insurance.payment", entityType: "insurance_payments", entityId: row.id, actorUserId: ctx.user.id,
      details: { policy_id: policyId, policy_number: p.policy_number, amount_minor: amt.toString(), method: v.method, reference: v.reference, paid_on: v.paidOn } });
    return left === amt ? `Payment saved. Policy ${p.policy_number} is paid in full.` : `Payment saved. ${kes(left - amt)} is still owing.`;
  });
}

export async function voidPremiumPayment(paymentId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const reason = str(form, "reason").slice(0, 300);
  if (reason.length < 3) return { error: "Give a reason for voiding it." };
  return fleetAction("fleet.insurance.create", PATHS, async (ctx, tx) => {
    const [x] = await tx<{ policy_id: string }[]>`SELECT policy_id FROM insurance_payments WHERE id = ${paymentId}`;
    if (!x) throw new UserError("That payment does not exist.");
    const p = await payablePolicy(tx, x.policy_id);
    assertCan(ctx.principal, "fleet.insurance.create", { orgUnitId: p.org_unit_id });
    const [posted] = await tx<{ number: string }[]>`SELECT j.number FROM insurance_payments x JOIN journals j ON j.id = x.journal_id WHERE x.id = ${paymentId} AND j.reversed_by IS NULL`;
    if (posted) throw new UserError(`This payment is in the books as ${posted.number}. The accountant reverses that entry first, then you can void it.`);
    const done = await tx`UPDATE insurance_payments SET voided_at = now(), voided_by = ${ctx.user.id}, void_reason = ${reason}
                           WHERE id = ${paymentId} AND voided_at IS NULL RETURNING id`;
    if (!done.length) throw new UserError("That payment is already void.");
    await audit(tx, { action: "fleet.insurance.payment_void", entityType: "insurance_payments", entityId: paymentId, actorUserId: ctx.user.id, details: { reason } });
    return "Payment voided. It stays on record with your reason.";
  });
}

// ---------------------------------------------------------------------------
// Claims
// ---------------------------------------------------------------------------
export async function reportClaim(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = z.object({
    vehicleId: z.string().uuid("Choose a vehicle."),
    incidentType: z.enum(["own_damage", "third_party_property", "third_party_injury", "theft", "fire", "windscreen", "flood", "other"]),
    incidentAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "The date and time of the incident are required."),
    location: z.string().trim().min(2, "Where it happened is required.").max(200),
    description: z.string().trim().min(5, "Describe what happened.").max(2000),
    driverName: optText(120), policeStation: optText(120), policeAbstractNo: optText(60),
  }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  const docs = form.getAll("documents").map(String).filter((d) => d in CLAIM_DOCUMENTS);
  const totalLoss = form.get("totalLoss") === "on";
  return fleetAction("fleet.claim.create", PATHS, async (ctx, tx) => {
    const veh = await custodianUnit(tx, v.vehicleId);
    assertCan(ctx.principal, "fleet.claim.create", { orgUnitId: veh.org_unit_id });
    const estimate = amount("Estimate", str(form, "estimate"));
    // Incident time is entered in Nairobi time.
    const incidentAt = new Date(`${v.incidentAt}:00+03:00`);
    if (incidentAt.getTime() > Date.now() + 60_000) throw new UserError("An incident cannot be in the future.");
    const day = v.incidentAt.slice(0, 10);
    const [pol] = await tx<{ id: string; cover_type: string }[]>`
      SELECT id, cover_type FROM insurance_policies WHERE vehicle_id = ${v.vehicleId} AND status = 'in_force'
         AND start_date <= ${day}::date AND end_date >= ${day}::date LIMIT 1`;
    if (!pol) throw new UserError(`${veh.registration_no} had no policy in force on ${day}, so there is nothing to claim against.`);
    if (pol.cover_type === "tpo" && ["own_damage", "theft", "fire", "windscreen", "flood"].includes(v.incidentType)) {
      throw new UserError("Third-party-only cover does not pay for damage to or loss of the vehicle itself.");
    }
    if (pol.cover_type === "tpft" && ["own_damage", "windscreen", "flood"].includes(v.incidentType)) {
      throw new UserError("Third party, fire & theft cover does not pay for accidental damage to the vehicle itself.");
    }
    await tx`SELECT pg_advisory_xact_lock(hashtext('claim_no:' || app_tenant_id()::text))`;
    const year = day.slice(0, 4);
    const [{ n }] = await tx<{ n: number }[]>`
      SELECT count(*)::int + 1 AS n FROM insurance_claims WHERE claim_no LIKE ${`CLM-${year}-%`}`;
    const claimNo = `CLM-${year}-${String(n).padStart(4, "0")}`;
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO insurance_claims (tenant_id, claim_no, vehicle_id, policy_id, incident_type, incident_at, location, description,
                                    driver_name, police_station, police_abstract_no, estimate_minor, total_loss, documents, reported_by)
      VALUES (app_tenant_id(), ${claimNo}, ${v.vehicleId}, ${pol.id}, ${v.incidentType}, ${incidentAt}, ${v.location}, ${v.description},
              ${v.driverName}, ${v.policeStation}, ${v.policeAbstractNo}, ${estimate?.toString() ?? null}, ${totalLoss}, ${docs}, ${ctx.user.id})
      RETURNING id`;
    await tx`INSERT INTO claim_events (tenant_id, claim_id, from_status, to_status, amount_minor, note, actor_user_id)
             VALUES (app_tenant_id(), ${row.id}, NULL, 'reported', ${estimate?.toString() ?? null}, ${v.description.slice(0, 300)}, ${ctx.user.id})`;
    await audit(tx, { action: "fleet.claim.report", entityType: "insurance_claims", entityId: row.id, actorUserId: ctx.user.id,
      details: { claim_no: claimNo, vehicle_id: v.vehicleId, incident_type: v.incidentType } });
    return `Claim ${claimNo} reported. Notify the insurer promptly; most policies require notice within days of the incident.`;
  });
}

export async function advanceClaim(claimId: string, to: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const note = str(form, "note").slice(0, 500) || null;
  const perm = to === "accepted" ? "fleet.claim.approve" : "fleet.claim.create";
  return fleetAction(perm, PATHS.concat(`/fleet/claims/${claimId}`), async (ctx, tx) => {
    const [c] = await tx<{ id: string; claim_no: string; status: string; reported_by: string; vehicle_id: string; offer_minor: string | null }[]>`
      SELECT id, claim_no, status, reported_by, vehicle_id, offer_minor::text FROM insurance_claims WHERE id = ${claimId} FOR UPDATE`;
    if (!c) throw new UserError("A claim with that id does not exist.");
    if (!(CLAIM_TRANSITIONS[c.status] ?? []).includes(to)) {
      throw new UserError(`A claim that is "${CLAIM_STATUS[c.status]?.label}" cannot move to "${CLAIM_STATUS[to]?.label ?? to}".`);
    }
    const veh = await custodianUnit(tx, c.vehicle_id);
    assertCan(ctx.principal, perm, { orgUnitId: veh.org_unit_id });
    let amt: bigint | null = null;
    if (to === "accepted") {
      // Maker-checker: the person who reported the claim cannot accept the settlement.
      assertNotMaker(ctx.principal, c.reported_by, "accept the settlement of");
      await tx`UPDATE insurance_claims SET status = 'accepted', accepted_by = ${ctx.user.id}, accepted_at = now(), updated_at = now() WHERE id = ${claimId}`;
      amt = c.offer_minor ? BigInt(c.offer_minor) : null;
    } else if (to === "submitted") {
      const ref = str(form, "insurerClaimRef").slice(0, 60) || null;
      await tx`UPDATE insurance_claims SET status = 'submitted', insurer_claim_ref = coalesce(${ref}, insurer_claim_ref), updated_at = now() WHERE id = ${claimId}`;
    } else if (to === "assessed") {
      amt = amount("Assessed amount", str(form, "amount"), true);
      await tx`UPDATE insurance_claims SET status = 'assessed', assessed_minor = ${amt!.toString()}, updated_at = now() WHERE id = ${claimId}`;
    } else if (to === "offer_received") {
      amt = amount("Offer amount", str(form, "amount"), true);
      const excess = amount("Excess", str(form, "excess"));
      await tx`UPDATE insurance_claims SET status = 'offer_received', offer_minor = ${amt!.toString()},
                 excess_minor = coalesce(${excess?.toString() ?? null}::bigint, excess_minor), updated_at = now() WHERE id = ${claimId}`;
    } else if (to === "settled") {
      amt = amount("Amount received", str(form, "amount"), true);
      await tx`UPDATE insurance_claims SET status = 'settled', settled_minor = ${amt!.toString()}, updated_at = now() WHERE id = ${claimId}`;
    } else if (to === "rejected" || to === "withdrawn") {
      if (!note) throw new UserError("A reason is required.");
      await tx`UPDATE insurance_claims SET status = ${to}, updated_at = now() WHERE id = ${claimId}`;
    }
    await tx`INSERT INTO claim_events (tenant_id, claim_id, from_status, to_status, amount_minor, note, actor_user_id)
             VALUES (app_tenant_id(), ${claimId}, ${c.status}, ${to}, ${amt?.toString() ?? null}, ${note}, ${ctx.user.id})`;
    await audit(tx, { action: `fleet.claim.${to}`, entityType: "insurance_claims", entityId: claimId, actorUserId: ctx.user.id,
      details: { claim_no: c.claim_no, from: c.status, to, amount_minor: amt?.toString() ?? null, note } });
    return `${c.claim_no}: ${CLAIM_STATUS[to].label}.`;
  });
}

export async function updateClaimDocuments(claimId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const docs = form.getAll("documents").map(String).filter((d) => d in CLAIM_DOCUMENTS);
  return fleetAction("fleet.claim.create", PATHS.concat(`/fleet/claims/${claimId}`), async (ctx, tx) => {
    const [c] = await tx<{ claim_no: string; vehicle_id: string; documents: string[] }[]>`
      SELECT claim_no, vehicle_id, documents FROM insurance_claims WHERE id = ${claimId}`;
    if (!c) throw new UserError("A claim with that id does not exist.");
    const veh = await custodianUnit(tx, c.vehicle_id);
    assertCan(ctx.principal, "fleet.claim.create", { orgUnitId: veh.org_unit_id });
    await tx`UPDATE insurance_claims SET documents = ${docs}, updated_at = now() WHERE id = ${claimId}`;
    await audit(tx, { action: "fleet.claim.documents", entityType: "insurance_claims", entityId: claimId, actorUserId: ctx.user.id,
      details: { from: c.documents, to: docs } });
    return `Document checklist for ${c.claim_no} saved.`;
  });
}

// ---------------------------------------------------------------------------
// Premium rates: versioned policy rules, maker-checker approval.
// ---------------------------------------------------------------------------
export async function draftRate(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = z.object({
    usage: z.enum(["private", "commercial", "psv"]),
    cover: z.enum(["comprehensive", "tpft", "tpo"]),
    validFrom: date,
    sourceReference: z.string().trim().min(3, "Cite the source: the insurer's quotation or tariff, and the IRA notice / Finance Act for levies.").max(300),
    notes: optText(500),
  }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  return fleetAction("fleet.insurance.configure", "/fleet/insurance", async (ctx, tx) => {
    const extensions: Partial<Record<string, ExtensionRate>> = {};
    for (const code of EXTENSIONS) {
      const rate = str(form, `ext_${code}_rate`);
      const fixed = amount("Extension amount", str(form, `ext_${code}_fixed`));
      if (!rate && fixed === null) continue;
      extensions[code] = { rate_bp: percent("Extension rate", rate), min_minor: amount("Extension minimum", str(form, `ext_${code}_min`))?.toString() ?? null,
        fixed_minor: fixed?.toString() ?? null };
    }
    const fixedPremium = amount("Fixed premium", str(form, "fixedPremium"));
    const rateText = str(form, "rate");
    if (v.cover === "tpo" && fixedPremium === null) throw new UserError("Third-party-only cover needs a fixed annual premium.");
    if (v.cover !== "tpo" && !rateText) throw new UserError("Comprehensive and TPFT cover need a basic rate on the sum insured.");
    const params: InsuranceRateParams = {
      usage: v.usage, cover: v.cover,
      rate_bp: v.cover === "tpo" ? null : percent("Basic rate", rateText),
      fixed_premium_minor: v.cover === "tpo" ? fixedPremium!.toString() : null,
      minimum_premium_minor: amount("Minimum premium", str(form, "minimumPremium"))?.toString() ?? null,
      extensions,
      training_levy_bp: percent("Training levy", str(form, "trainingLevy")),
      pcf_levy_bp: percent("PCF levy", str(form, "pcfLevy")),
      stamp_duty_minor: (amount("Stamp duty", str(form, "stampDuty")) ?? 0n).toString(),
    };
    const code = rateCode(v.usage, v.cover);
    const [open] = await tx`SELECT 1 FROM policy_rules WHERE kind = 'insurance_rate' AND code = ${code} AND status = 'draft'`;
    if (open) throw new UserError("A draft for this rate is already waiting for approval. Approve, reject or withdraw it first.");
    const [latest] = await tx<{ valid_from: string }[]>`
      SELECT valid_from::text FROM policy_rules WHERE kind = 'insurance_rate' AND code = ${code} AND status = 'approved'
       ORDER BY valid_from DESC LIMIT 1`;
    if (latest && v.validFrom <= latest.valid_from) {
      throw new UserError(`A new version must take effect after ${latest.valid_from}, when the current version started. History is never rewritten.`);
    }
    const [{ next }] = await tx<{ next: number }[]>`
      SELECT coalesce(max(version), 0) + 1 AS next FROM policy_rules WHERE kind = 'insurance_rate' AND code = ${code}`;
    const name = `${USAGE_LABELS[v.usage].split(" (")[0]} · ${COVER_LABELS[v.cover]}`;
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO policy_rules (tenant_id, kind, code, name, version, params, valid_from, source_reference, notes, created_by)
      VALUES (app_tenant_id(), 'insurance_rate', ${code}, ${name}, ${next}, ${tx.json(params as never)}, ${v.validFrom},
              ${v.sourceReference}, ${v.notes}, ${ctx.user.id}) RETURNING id`;
    await audit(tx, { action: "fleet.rate.draft", entityType: "policy_rules", entityId: row.id, actorUserId: ctx.user.id,
      details: { code, version: next, valid_from: v.validFrom, params } });
    return `Version ${next} of ${name} drafted. Another authorised person must approve it before renewals use it.`;
  });
}

export async function decideRate(ruleId: string, decision: "approve" | "reject", _prev?: ActionResult, form?: FormData): Promise<ActionResult> {
  const note = String(form?.get("note") ?? "").trim().slice(0, 300) || null;
  return fleetAction("fleet.insurance.approve", "/fleet/insurance", async (ctx, tx) => {
    const [r] = await tx<{ code: string; name: string; version: number; valid_from: string; status: string; created_by: string }[]>`
      SELECT code, name, version, valid_from::text, status, created_by FROM policy_rules
       WHERE id = ${ruleId} AND kind = 'insurance_rate' FOR UPDATE`;
    if (!r) throw new UserError("A rate version with that id does not exist.");
    if (r.status !== "draft") throw new UserError("A version that has already been decided cannot be decided again.");
    assertNotMaker(ctx.principal, r.created_by, decision);
    if (decision === "approve") {
      const [latest] = await tx<{ id: string; valid_from: string }[]>`
        SELECT id, valid_from::text FROM policy_rules
         WHERE kind = 'insurance_rate' AND code = ${r.code} AND status = 'approved' AND valid_to IS NULL FOR UPDATE`;
      if (latest && r.valid_from <= latest.valid_from) throw new UserError(`A version must take effect after ${latest.valid_from}. Reject this draft and draft a later one.`);
      if (latest) await tx`UPDATE policy_rules SET valid_to = ${r.valid_from} WHERE id = ${latest.id}`;
    }
    await tx`UPDATE policy_rules SET status = ${decision === "approve" ? "approved" : "rejected"}, decided_by = ${ctx.user.id},
               decided_at = now(), decision_note = ${note} WHERE id = ${ruleId}`;
    await audit(tx, { action: `fleet.rate.${decision}`, entityType: "policy_rules", entityId: ruleId, actorUserId: ctx.user.id,
      details: { code: r.code, version: r.version, valid_from: r.valid_from, note } });
    return decision === "approve" ? `${r.name} v${r.version} approved. It applies from ${r.valid_from}.` : `${r.name} v${r.version} rejected.`;
  });
}

export async function withdrawRate(ruleId: string): Promise<ActionResult> {
  return fleetAction("fleet.insurance.configure", "/fleet/insurance", async (ctx, tx) => {
    const r = await tx`UPDATE policy_rules SET status = 'withdrawn' WHERE id = ${ruleId} AND kind = 'insurance_rate'
                        AND status = 'draft' AND created_by = ${ctx.user.id} RETURNING name, version`;
    if (!r.length) throw new UserError("Only the person who drafted a version can withdraw it, and only while it is a draft.");
    await audit(tx, { action: "fleet.rate.withdraw", entityType: "policy_rules", entityId: ruleId, actorUserId: ctx.user.id });
    return `${r[0].name} v${r[0].version} withdrawn.`;
  });
}
