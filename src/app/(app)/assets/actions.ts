"use server";

import { z } from "zod";
import { settingsAction as assetsAction } from "@/lib/settings/run";
import { UserError } from "@/lib/actions-util";
import { chosenParty } from "@/lib/registration-registers";
import { audit } from "@/lib/audit/log";
import { assertCan } from "@/lib/rbac/authz";
import { parseMoneyToMinor, parsePercentToBp } from "@/lib/settings/guards";
import {
  CATEGORIES, DOC_TYPES, KENYA_COUNTIES, KIND_PATH, METRICS, type InstitutionKind,
} from "@/lib/assets/catalog";
import type { ActionResult } from "@/components/ActionForm";
import type { Tx } from "@/lib/db";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A valid date is required.");
const optDate = (label: string) => z.string().trim().transform((s) => s || null)
  .refine((s) => s === null || /^\d{4}-\d{2}-\d{2}$/.test(s), `Check the ${label}.`);
const optText = (max: number) => z.string().trim().max(max).default("").transform((s) => s || null);
const optUuid = z.string().uuid().optional().or(z.literal("").transform(() => undefined));
const code = z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{1,19}$/, "A code is 2 to 20 capital letters, digits or hyphens, e.g. PRP-001.");
const county = z.string().refine((c) => (KENYA_COUNTIES as readonly string[]).includes(c), "Choose a county.");
const coord = (min: number, max: number, label: string) => z.string().trim().default("")
  .transform((s) => (s ? Number(s) : null))
  .refine((n) => n === null || (Number.isFinite(n) && n >= min && n <= max), `${label} must be inside Kenya.`);
const money = (label: string, v: string) => {
  try { return parseMoneyToMinor(v); } catch { throw new UserError(`${label}: an amount must be a positive number with at most 2 decimals.`); }
};
const first = (e: z.ZodError) => e.issues[0]?.message ?? "Check the form.";
const today = () => new Date().toISOString().slice(0, 10);

const PROPERTY_PATHS = ["/assets", "/assets/properties"];
const instPaths = (kind: InstitutionKind) => ["/assets", `/assets/${KIND_PATH[kind]}`];

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------
const PropertyDetails = z.object({
  name: z.string().trim().min(2, "A name is required.").max(160),
  useType: z.enum(["church","rectory","convent","school","health","institution","office","commercial","residential","agricultural","cemetery","vacant","mixed"]),
  titleStatus: z.enum(["freehold_title","leasehold_title","allotment_letter","sale_agreement","transfer_pending","community_land","no_documents","disputed"]),
  titleNumber: z.string().trim().toUpperCase().max(60).default("").transform((s) => s || null),
  leaseExpiry: optDate("lease expiry date"),
  county, subCounty: optText(60), location: optText(160),
  lat: coord(-5.5, 5.5, "Latitude"), lng: coord(33.5, 42.5, "Longitude"),
  area: z.string().trim().default("").transform((s) => (s ? Number(s) : null)).refine((n) => n === null || (Number.isFinite(n) && n > 0), "Area must be a positive number."),
  areaUnit: z.enum(["acres","hectares","sq_m"]).optional().or(z.literal("").transform(() => undefined)),
  legalOwnerId: optUuid, financialEntityId: optUuid,
  custodianUnitId: z.string().uuid("A custodian unit is required."),
  acquisition: z.enum(["purchase","donation","government_allotment","bequest","community_grant","other"]).optional().or(z.literal("").transform(() => undefined)),
  acquiredOn: optDate("acquisition date"),
  acquisitionCost: z.string().default(""),
  encumbrances: optText(500), notes: optText(500),
});
type PropertyInput = z.infer<typeof PropertyDetails>;

function checkProperty(v: PropertyInput) {
  if ((v.lat === null) !== (v.lng === null)) return "Give both latitude and longitude, or neither.";
  if ((v.area === null) !== !v.areaUnit) return "Give the area together with its unit.";
  if (v.titleStatus === "leasehold_title" && !v.leaseExpiry) return "A leasehold title needs the date the lease term ends.";
  if (["freehold_title", "leasehold_title"].includes(v.titleStatus) && !v.titleNumber) return "A title held needs its title number.";
  if (v.acquiredOn && v.acquiredOn > today()) return "The acquisition date cannot be in the future.";
  return null;
}

async function uniqueTitle(tx: Tx, titleNumber: string | null, exceptId?: string) {
  if (!titleNumber) return;
  const [dup] = await tx`SELECT code FROM properties WHERE upper(title_number) = upper(${titleNumber}) AND id <> ${exceptId ?? "00000000-0000-0000-0000-000000000000"}::uuid`;
  if (dup) throw new UserError(`Title ${titleNumber} is already on property ${dup.code}. One title, one property record.`);
}

export async function registerProperty(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = PropertyDetails.extend({ code }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: first(parsed.error) };
  const v = parsed.data;
  const bad = checkProperty(v);
  if (bad) return { error: bad };
  return assetsAction("assets.property.create", PROPERTY_PATHS, async (ctx, tx) => {
    assertCan(ctx.principal, "assets.property.create", { orgUnitId: v.custodianUnitId });
    const cost = money("Acquisition cost", v.acquisitionCost);
    const [dup] = await tx`SELECT 1 FROM properties WHERE code = ${v.code}`;
    if (dup) throw new UserError(`A property with code ${v.code} already exists.`);
    await uniqueTitle(tx, v.titleNumber);
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO properties (tenant_id, code, name, use_type, title_status, title_number, lease_expiry, county, sub_county, location, lat, lng,
                              area, area_unit, legal_owner_id, financial_entity_id, custodian_org_unit_id, acquisition, acquired_on,
                              acquisition_cost_minor, encumbrances, notes, created_by, updated_by)
      VALUES (app_tenant_id(), ${v.code}, ${v.name}, ${v.useType}, ${v.titleStatus}, ${v.titleNumber}, ${v.leaseExpiry}, ${v.county}, ${v.subCounty},
              ${v.location}, ${v.lat}, ${v.lng}, ${v.area}, ${v.areaUnit ?? null}, ${v.legalOwnerId ?? null}, ${v.financialEntityId ?? null},
              ${v.custodianUnitId}, ${v.acquisition ?? null}, ${v.acquiredOn}, ${cost?.toString() ?? null}, ${v.encumbrances}, ${v.notes},
              ${ctx.user.id}, ${ctx.user.id})
      RETURNING id`;
    // A known purchase price becomes the first (cost-basis) valuation.
    if (cost && cost > 0n && v.acquiredOn) {
      await tx`INSERT INTO property_valuations (tenant_id, property_id, valuation_date, value_minor, method, reference, created_by)
               VALUES (app_tenant_id(), ${row.id}, ${v.acquiredOn}, ${cost.toString()}, 'acquisition_cost', 'Acquisition cost at registration', ${ctx.user.id})`;
    }
    await audit(tx, { action: "assets.property.register", entityType: "properties", entityId: row.id, actorUserId: ctx.user.id,
      details: { code: v.code, title_status: v.titleStatus, custodian_unit: v.custodianUnitId } });
    return `${v.name} (${v.code}) registered.`;
  });
}

export async function updateProperty(propertyId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = PropertyDetails.extend({
    status: z.enum(["active","under_development","idle","encroached","disposed"]),
    disposedOn: optDate("disposal date"),
  }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: first(parsed.error) };
  const v = parsed.data;
  const bad = checkProperty(v);
  if (bad) return { error: bad };
  if ((v.status === "disposed") !== !!v.disposedOn) return { error: "A disposed property needs a disposal date, and only a disposed one." };
  return assetsAction("assets.property.create", [...PROPERTY_PATHS, `/assets/properties/${propertyId}`], async (ctx, tx) => {
    const [before] = await tx<{ code: string; status: string; title_status: string; custodian_org_unit_id: string; legal_owner_id: string | null }[]>`
      SELECT code, status, title_status, custodian_org_unit_id, legal_owner_id FROM properties WHERE id = ${propertyId} FOR UPDATE`;
    if (!before) throw new UserError("A property with that id does not exist.");
    // Both the current and the new custodian must be in the user's scope.
    assertCan(ctx.principal, "assets.property.create", { orgUnitId: before.custodian_org_unit_id });
    assertCan(ctx.principal, "assets.property.create", { orgUnitId: v.custodianUnitId });
    const cost = money("Acquisition cost", v.acquisitionCost);
    await uniqueTitle(tx, v.titleNumber, propertyId);
    await tx`UPDATE properties SET name = ${v.name}, use_type = ${v.useType}, title_status = ${v.titleStatus}, title_number = ${v.titleNumber},
               lease_expiry = ${v.leaseExpiry}, county = ${v.county}, sub_county = ${v.subCounty}, location = ${v.location}, lat = ${v.lat}, lng = ${v.lng},
               area = ${v.area}, area_unit = ${v.areaUnit ?? null}, legal_owner_id = ${v.legalOwnerId ?? null},
               financial_entity_id = ${v.financialEntityId ?? null}, custodian_org_unit_id = ${v.custodianUnitId}, acquisition = ${v.acquisition ?? null},
               acquired_on = ${v.acquiredOn}, acquisition_cost_minor = ${cost?.toString() ?? null}, encumbrances = ${v.encumbrances}, notes = ${v.notes},
               status = ${v.status}, disposed_on = ${v.disposedOn}, updated_at = now(), updated_by = ${ctx.user.id}
             WHERE id = ${propertyId}`;
    await audit(tx, { action: "assets.property.update", entityType: "properties", entityId: propertyId, actorUserId: ctx.user.id,
      details: {
        status_from: before.status, status_to: v.status, title_status_from: before.title_status, title_status_to: v.titleStatus,
        custodian_from: before.custodian_org_unit_id, custodian_to: v.custodianUnitId,
        legal_owner_from: before.legal_owner_id, legal_owner_to: v.legalOwnerId ?? null,
      } });
    return `${before.code} updated.`;
  });
}

export async function recordPropertyValuation(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = z.object({
    propertyId: z.string().uuid("Choose a property."),
    valuationDate: date,
    value: z.string().min(1, "A value is required."),
    landValue: z.string().default(""),
    method: z.enum(["registered_valuer","government_valuation","acquisition_cost","estimate"]),
    valuer: optText(120), reference: optText(120),
  }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: first(parsed.error) };
  const v = parsed.data;
  if (v.method === "registered_valuer" && !v.valuer) return { error: "A registered valuer's report must name the valuer." };
  if (v.valuationDate > today()) return { error: "A valuation date cannot be in the future." };
  return assetsAction("assets.property.create", [...PROPERTY_PATHS, `/assets/properties/${v.propertyId}`], async (ctx, tx) => {
    const value = money("Value", v.value);
    const land = money("Land value", v.landValue);
    if (!value || value === 0n) throw new UserError("A valuation must be more than zero.");
    if (land !== null && land > value) throw new UserError("The land component cannot exceed the total value.");
    const [pr] = await tx<{ code: string; custodian_org_unit_id: string }[]>`SELECT code, custodian_org_unit_id FROM properties WHERE id = ${v.propertyId}`;
    if (!pr) throw new UserError("A property with that id does not exist.");
    assertCan(ctx.principal, "assets.property.create", { orgUnitId: pr.custodian_org_unit_id });
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO property_valuations (tenant_id, property_id, valuation_date, value_minor, land_value_minor, method, valuer, reference, created_by)
      VALUES (app_tenant_id(), ${v.propertyId}, ${v.valuationDate}, ${value.toString()}, ${land?.toString() ?? null}, ${v.method}, ${v.valuer}, ${v.reference}, ${ctx.user.id})
      RETURNING id`;
    await audit(tx, { action: "assets.property.valuation", entityType: "property_valuations", entityId: row.id, actorUserId: ctx.user.id,
      details: { property_id: v.propertyId, value_minor: value.toString(), valuation_date: v.valuationDate, method: v.method } });
    return `Valuation recorded for ${pr.code}.`;
  });
}

export async function recordLease(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = z.object({
    propertyId: z.string().uuid("Choose a property."),
    direction: z.enum(["let_out","leased_in"]),
    counterparty: z.string({ error: "Choose a registered organisation." }).min(1, "Choose a registered organisation."),
    premises: optText(160), purpose: optText(160),
    startDate: date, endDate: optDate("end date"),
    rent: z.string().min(1, "The rent is required."),
    rentFrequency: z.enum(["monthly","quarterly","annual"]),
    deposit: z.string().default(""), escalation: z.string().default(""),
    agreementRef: optText(80),
  }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: first(parsed.error) };
  const v = parsed.data;
  if (v.endDate && v.endDate <= v.startDate) return { error: "The end date must be after the start date." };
  return assetsAction("assets.lease.create", [...PROPERTY_PATHS, `/assets/properties/${v.propertyId}`], async (ctx, tx) => {
    const rent = money("Rent", v.rent);
    const deposit = money("Deposit", v.deposit);
    let escalation: number | null = null;
    if (v.escalation.trim()) {
      try { escalation = parsePercentToBp(v.escalation); } catch { throw new UserError("Escalation must be a percentage such as 5 or 7.5."); }
    }
    if (rent === null) throw new UserError("The rent is required.");
    const [pr] = await tx<{ code: string; custodian_org_unit_id: string; status: string }[]>`
      SELECT code, custodian_org_unit_id, status FROM properties WHERE id = ${v.propertyId}`;
    if (!pr) throw new UserError("A property with that id does not exist.");
    if (pr.status === "disposed") throw new UserError("A disposed property cannot take a new lease.");
    assertCan(ctx.principal, "assets.lease.create", { orgUnitId: pr.custodian_org_unit_id });
    const party = await chosenParty(tx, "property_leases", v.counterparty);
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO property_leases (tenant_id, party_id, property_id, direction, counterparty, premises, purpose, start_date, end_date, rent_minor,
                                   rent_frequency, deposit_minor, escalation_bp, agreement_ref, created_by)
      VALUES (app_tenant_id(), ${party.id}, ${v.propertyId}, ${v.direction}, ${party.name}, ${v.premises}, ${v.purpose}, ${v.startDate}, ${v.endDate},
              ${rent.toString()}, ${v.rentFrequency}, ${deposit?.toString() ?? null}, ${escalation}, ${v.agreementRef}, ${ctx.user.id})
      RETURNING id`;
    await audit(tx, { action: "assets.lease.record", entityType: "property_leases", entityId: row.id, actorUserId: ctx.user.id,
      details: { property_id: v.propertyId, direction: v.direction, counterparty: party.name, rent_minor: rent.toString(), frequency: v.rentFrequency } });
    return `Lease with ${party.name} recorded on ${pr.code}.`;
  });
}

/** End a lease at term, or terminate it early with a reason. The row is kept. */
export async function endLease(leaseId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = z.object({
    outcome: z.enum(["ended","terminated"]),
    onDate: date,
    reason: optText(300),
  }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: first(parsed.error) };
  const v = parsed.data;
  if (v.outcome === "terminated" && !v.reason) return { error: "An early termination needs a reason." };
  return assetsAction("assets.lease.create", PROPERTY_PATHS, async (ctx, tx) => {
    const [l] = await tx<{ property_id: string; counterparty: string; status: string; start_date: string; custodian_org_unit_id: string }[]>`
      SELECT l.property_id, l.counterparty, l.status, l.start_date::text, p.custodian_org_unit_id
        FROM property_leases l JOIN properties p ON p.id = l.property_id WHERE l.id = ${leaseId} FOR UPDATE OF l`;
    if (!l) throw new UserError("A lease with that id does not exist.");
    if (l.status !== "active") throw new UserError("That lease has already ended.");
    if (v.onDate < l.start_date) throw new UserError("A lease cannot end before it started.");
    assertCan(ctx.principal, "assets.lease.create", { orgUnitId: l.custodian_org_unit_id });
    if (v.outcome === "terminated") {
      await tx`UPDATE property_leases SET status = 'terminated', terminated_on = ${v.onDate}, termination_reason = ${v.reason} WHERE id = ${leaseId}`;
    } else {
      await tx`UPDATE property_leases SET status = 'ended', end_date = coalesce(least(end_date, ${v.onDate}::date), ${v.onDate}::date) WHERE id = ${leaseId}`;
    }
    await audit(tx, { action: `assets.lease.${v.outcome}`, entityType: "property_leases", entityId: leaseId, actorUserId: ctx.user.id,
      details: { on: v.onDate, reason: v.reason } });
    return `Lease with ${l.counterparty} ${v.outcome === "terminated" ? "terminated" : "ended"} on ${v.onDate}.`;
  });
}

// ---------------------------------------------------------------------------
// Institutions
// ---------------------------------------------------------------------------
const optInt = (label: string, min: number, max: number) => z.string().trim().default("")
  .transform((s) => (s ? Number(s) : null))
  .refine((n) => n === null || (Number.isInteger(n) && n >= min && n <= max), `${label} must be a whole number from ${min} to ${max}.`);

const InstitutionDetails = z.object({
  category: z.string(),
  name: z.string().trim().min(2, "A name is required.").max(160),
  ownership: z.enum(["public_sponsored","church_owned","congregation_owned","partnership","other"]),
  ownerLegalEntityId: optUuid, ownerName: optText(160),
  sponsorLegalEntityId: optUuid, sponsorName: optText(160),
  operatorName: optText(160),
  reportingUnitId: z.string().uuid("A reporting unit is required."),
  propertyId: optUuid,
  registrationNumber: optText(60), regulator: optText(120),
  county, location: optText(160),
  lat: coord(-5.5, 5.5, "Latitude"), lng: coord(33.5, 42.5, "Longitude"),
  headTitle: optText(60), headName: optText(120),
  phone: z.string().trim().max(20).default("").transform((s) => s || null).refine((s) => s === null || /^\+?[0-9 ]{7,16}$/.test(s), "Check the phone number."),
  email: z.string().trim().max(120).default("").transform((s) => s || null).refine((s) => s === null || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s), "Check the email address."),
  establishedYear: optInt("Year established", 1800, new Date().getFullYear()),
  gender: z.enum(["mixed","boys","girls"]).optional().or(z.literal("").transform(() => undefined)),
  boarding: z.enum(["day","boarding","day_boarding"]).optional().or(z.literal("").transform(() => undefined)),
  curriculum: z.enum(["cbc","844","international","tvet"]).optional().or(z.literal("").transform(() => undefined)),
  kephLevel: optInt("KEPH level", 1, 6),
  beds: optInt("Beds", 0, 5000),
  shaStatus: z.enum(["contracted","accredited","pending","not_accredited"]).optional().or(z.literal("").transform(() => undefined)),
  notes: optText(500),
});
type InstitutionInput = z.infer<typeof InstitutionDetails>;

function checkInstitution(kind: InstitutionKind, v: InstitutionInput) {
  if (!CATEGORIES[kind][v.category]) return "Choose a category.";
  if ((v.lat === null) !== (v.lng === null)) return "Give both latitude and longitude, or neither.";
  if (v.ownerLegalEntityId && v.ownerName) return "Choose a registered owner or type an owner's name, not both.";
  if (v.sponsorLegalEntityId && v.sponsorName) return "Choose a registered sponsor or type a sponsor's name, not both.";
  if (v.ownership === "public_sponsored" && !v.sponsorLegalEntityId && !v.sponsorName) return "A public, Church-sponsored institution needs its sponsor.";
  return null;
}

/** Only columns that belong to the kind are kept (the database also checks this). */
function kindColumns(kind: InstitutionKind, v: InstitutionInput) {
  return {
    gender: kind === "school" ? v.gender ?? null : null,
    boarding: kind === "school" ? v.boarding ?? null : null,
    curriculum: kind === "school" ? v.curriculum ?? null : null,
    keph: kind === "health" ? v.kephLevel : null,
    beds: kind === "health" ? v.beds : null,
    sha: kind === "health" ? v.shaStatus ?? null : null,
  };
}

export async function registerInstitution(kind: InstitutionKind, _: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = InstitutionDetails.extend({ code }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: first(parsed.error) };
  const v = parsed.data;
  const bad = checkInstitution(kind, v);
  if (bad) return { error: bad };
  const k = kindColumns(kind, v);
  return assetsAction("assets.institution.create", instPaths(kind), async (ctx, tx) => {
    assertCan(ctx.principal, "assets.institution.create", { orgUnitId: v.reportingUnitId });
    const [dup] = await tx`SELECT 1 FROM institutions WHERE code = ${v.code}`;
    if (dup) throw new UserError(`An institution with code ${v.code} already exists.`);
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO institutions (tenant_id, kind, category, code, name, ownership, owner_legal_entity_id, owner_name, sponsor_legal_entity_id,
                                sponsor_name, operator_name, reporting_org_unit_id, property_id, registration_number, regulator, county, location,
                                lat, lng, head_title, head_name, phone, email, established_year, gender, boarding, curriculum, keph_level, beds,
                                sha_status, notes, created_by, updated_by)
      VALUES (app_tenant_id(), ${kind}, ${v.category}, ${v.code}, ${v.name}, ${v.ownership}, ${v.ownerLegalEntityId ?? null}, ${v.ownerName},
              ${v.sponsorLegalEntityId ?? null}, ${v.sponsorName}, ${v.operatorName}, ${v.reportingUnitId}, ${v.propertyId ?? null},
              ${v.registrationNumber}, ${v.regulator}, ${v.county}, ${v.location}, ${v.lat}, ${v.lng}, ${v.headTitle}, ${v.headName}, ${v.phone},
              ${v.email}, ${v.establishedYear}, ${k.gender}, ${k.boarding}, ${k.curriculum}, ${k.keph}, ${k.beds}, ${k.sha}, ${v.notes},
              ${ctx.user.id}, ${ctx.user.id})
      RETURNING id`;
    await audit(tx, { action: "assets.institution.register", entityType: "institutions", entityId: row.id, actorUserId: ctx.user.id,
      details: { kind, code: v.code, category: v.category, reporting_unit: v.reportingUnitId } });
    return `${v.name} (${v.code}) registered.`;
  });
}

export async function updateInstitution(institutionId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = InstitutionDetails.extend({
    status: z.enum(["operational","under_construction","suspended","closed"]),
  }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: first(parsed.error) };
  const v = parsed.data;
  return assetsAction("assets.institution.create", ["/assets"], async (ctx, tx) => {
    const [before] = await tx<{ kind: InstitutionKind; code: string; status: string; reporting_org_unit_id: string }[]>`
      SELECT kind, code, status, reporting_org_unit_id FROM institutions WHERE id = ${institutionId} FOR UPDATE`;
    if (!before) throw new UserError("An institution with that id does not exist.");
    const bad = checkInstitution(before.kind, v);
    if (bad) throw new UserError(bad);
    assertCan(ctx.principal, "assets.institution.create", { orgUnitId: before.reporting_org_unit_id });
    assertCan(ctx.principal, "assets.institution.create", { orgUnitId: v.reportingUnitId });
    const k = kindColumns(before.kind, v);
    await tx`UPDATE institutions SET category = ${v.category}, name = ${v.name}, ownership = ${v.ownership},
               owner_legal_entity_id = ${v.ownerLegalEntityId ?? null}, owner_name = ${v.ownerName},
               sponsor_legal_entity_id = ${v.sponsorLegalEntityId ?? null}, sponsor_name = ${v.sponsorName}, operator_name = ${v.operatorName},
               reporting_org_unit_id = ${v.reportingUnitId}, property_id = ${v.propertyId ?? null}, registration_number = ${v.registrationNumber},
               regulator = ${v.regulator}, county = ${v.county}, location = ${v.location}, lat = ${v.lat}, lng = ${v.lng},
               head_title = ${v.headTitle}, head_name = ${v.headName}, phone = ${v.phone}, email = ${v.email}, established_year = ${v.establishedYear},
               gender = ${k.gender}, boarding = ${k.boarding}, curriculum = ${k.curriculum}, keph_level = ${k.keph}, beds = ${k.beds},
               sha_status = ${k.sha}, notes = ${v.notes}, status = ${v.status}, updated_at = now(), updated_by = ${ctx.user.id}
             WHERE id = ${institutionId}`;
    await audit(tx, { action: "assets.institution.update", entityType: "institutions", entityId: institutionId, actorUserId: ctx.user.id,
      details: { status_from: before.status, status_to: v.status, reporting_from: before.reporting_org_unit_id, reporting_to: v.reportingUnitId } });
    return `${before.code} updated.`;
  });
}

/** Upsert one aggregate figure per institution, period and metric. Counts only. */
export async function recordIndicator(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = z.object({
    institutionId: z.string().uuid("Choose an institution."),
    period: z.string().trim().toUpperCase().regex(/^\d{4}(-(T[1-3]|Q[1-4]|(0[1-9]|1[0-2])))?$/, "A period is a year (2026), term (2026-T1), quarter (2026-Q2) or month (2026-03)."),
    metric: z.string(),
    value: z.string().trim().transform(Number).refine((n) => Number.isFinite(n) && n >= 0 && n < 1e12, "A value must be zero or more."),
    source: optText(160),
  }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: first(parsed.error) };
  const v = parsed.data;
  return assetsAction("assets.indicator.create", ["/assets"], async (ctx, tx) => {
    const [i] = await tx<{ kind: InstitutionKind; code: string; reporting_org_unit_id: string }[]>`
      SELECT kind, code, reporting_org_unit_id FROM institutions WHERE id = ${v.institutionId}`;
    if (!i) throw new UserError("An institution with that id does not exist.");
    if (!METRICS[i.kind][v.metric]) throw new UserError("Choose an indicator that applies to this kind of institution.");
    assertCan(ctx.principal, "assets.indicator.create", { orgUnitId: i.reporting_org_unit_id });
    const [prev] = await tx<{ value: string }[]>`SELECT value::text FROM institution_indicators
      WHERE institution_id = ${v.institutionId} AND period = ${v.period} AND metric = ${v.metric}`;
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO institution_indicators (tenant_id, institution_id, period, metric, value, source, created_by)
      VALUES (app_tenant_id(), ${v.institutionId}, ${v.period}, ${v.metric}, ${v.value}, ${v.source}, ${ctx.user.id})
      ON CONFLICT (institution_id, period, metric) DO UPDATE SET value = EXCLUDED.value, source = EXCLUDED.source,
        created_by = EXCLUDED.created_by, created_at = now()
      RETURNING id`;
    // A correction overwrites the figure; the audit trail keeps the old value.
    await audit(tx, { action: prev ? "assets.indicator.correct" : "assets.indicator.record", entityType: "institution_indicators", entityId: row.id,
      actorUserId: ctx.user.id, details: { institution_id: v.institutionId, period: v.period, metric: v.metric, from: prev?.value ?? null, to: String(v.value) } });
    return prev ? `${i.code} ${v.period}: corrected from ${prev.value} to ${v.value}.` : `${i.code} ${v.period} recorded.`;
  });
}

// ---------------------------------------------------------------------------
// Documents (title evidence, licences, certificates)
// ---------------------------------------------------------------------------
export async function recordDocument(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = z.object({
    subject: z.string().regex(/^(property|institution):[0-9a-f-]{36}$/i, "Choose what the document is for."),
    docType: z.string(),
    referenceNo: optText(80), issuer: optText(120),
    issuedOn: optDate("issue date"), expiresOn: optDate("expiry date"),
    amount: z.string().default(""),
    custody: optText(160), notes: optText(300),
    supersedes: optUuid,
  }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: first(parsed.error) };
  const v = parsed.data;
  const [subjectKind, subjectId] = v.subject.split(":") as ["property" | "institution", string];
  if (v.issuedOn && v.expiresOn && v.expiresOn <= v.issuedOn) return { error: "The expiry date must be after the issue date." };
  if (v.issuedOn && v.issuedOn > today()) return { error: "The issue date cannot be in the future." };
  return assetsAction("assets.compliance.create", ["/assets", "/assets/properties", "/assets/schools", "/assets/health", "/assets/institutions"], async (ctx, tx) => {
    const amount = money("Amount", v.amount);
    let unit: string, label: string, docKind: "property" | InstitutionKind;
    if (subjectKind === "property") {
      const [p] = await tx<{ code: string; custodian_org_unit_id: string }[]>`SELECT code, custodian_org_unit_id FROM properties WHERE id = ${subjectId}`;
      if (!p) throw new UserError("That property does not exist.");
      unit = p.custodian_org_unit_id; label = p.code; docKind = "property";
    } else {
      const [i] = await tx<{ code: string; kind: InstitutionKind; reporting_org_unit_id: string }[]>`
        SELECT code, kind, reporting_org_unit_id FROM institutions WHERE id = ${subjectId}`;
      if (!i) throw new UserError("That institution does not exist.");
      unit = i.reporting_org_unit_id; label = i.code; docKind = i.kind;
    }
    if (!DOC_TYPES[docKind][v.docType]) throw new UserError("Choose a document type that applies to this record.");
    assertCan(ctx.principal, "assets.compliance.create", { orgUnitId: unit });
    if (v.supersedes) {
      const [old] = await tx<{ property_id: string | null; institution_id: string | null; superseded_by: string | null }[]>`
        SELECT property_id, institution_id, superseded_by FROM asset_documents WHERE id = ${v.supersedes} FOR UPDATE`;
      if (!old || (old.property_id ?? old.institution_id) !== subjectId) throw new UserError("The document being renewed belongs to another record.");
      if (old.superseded_by) throw new UserError("That document has already been replaced.");
    }
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO asset_documents (tenant_id, property_id, institution_id, doc_type, reference_no, issuer, issued_on, expires_on, amount_minor,
                                   custody, notes, created_by)
      VALUES (app_tenant_id(), ${subjectKind === "property" ? subjectId : null}, ${subjectKind === "institution" ? subjectId : null}, ${v.docType},
              ${v.referenceNo}, ${v.issuer}, ${v.issuedOn}, ${v.expiresOn}, ${amount?.toString() ?? null}, ${v.custody}, ${v.notes}, ${ctx.user.id})
      RETURNING id`;
    if (v.supersedes) await tx`UPDATE asset_documents SET superseded_by = ${row.id} WHERE id = ${v.supersedes}`;
    await audit(tx, { action: v.supersedes ? "assets.document.renew" : "assets.document.record", entityType: "asset_documents", entityId: row.id,
      actorUserId: ctx.user.id, details: { subject: v.subject, doc_type: v.docType, expires_on: v.expiresOn, supersedes: v.supersedes ?? null } });
    return v.supersedes ? `Renewal recorded for ${label}; the earlier document is kept as history.` : `Document recorded for ${label}.`;
  });
}
