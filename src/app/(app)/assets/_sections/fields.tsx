import Link from "next/link";
import { requireContext } from "@/lib/auth/session";
import { withTenant, type Tx } from "@/lib/db";
import { todayIn } from "@/lib/fleet/queries";
import { Field } from "@/components/ui";
import { Select, opts, toMoneyInput } from "@/app/(app)/fleet/_sections/fields";
import {
  ACQUISITION, AREA_UNITS, CATEGORIES, DOC_TYPES, KENYA_COUNTIES, KIND_PATH, OWNERSHIP, PROPERTY_USES, SCHOOL_BOARDING,
  SCHOOL_CURRICULUM, SCHOOL_GENDER, SHA_STATUS, TITLE_STATUS, type InstitutionKind,
} from "@/lib/assets/catalog";
import type { InstitutionRow, PropertyRow } from "@/lib/assets/queries";

export { Select, opts, toMoneyInput };

export const ctxTx = async () => {
  const ctx = await requireContext();
  const run = <T,>(fn: (tx: Tx) => Promise<T>) => withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, fn);
  return { ctx, run, today: todayIn(ctx.tenant.timezone) };
};

type Opt = { id: string; name: string };
const toOpts = (r: Opt[]) => r.map((o) => ({ value: o.id, label: o.name }));
const counties = KENYA_COUNTIES.map((c) => ({ value: c, label: c }));

export const PropLink = ({ id, code, name }: { id: string; code: string; name?: string }) => (
  <Link href={`/assets/properties/${id}`} className="font-black text-ocean underline-offset-2 hover:underline">{name ?? code}</Link>
);
export const InstLink = ({ id, kind, name }: { id: string; kind: InstitutionKind; name: string }) => (
  <Link href={`/assets/${KIND_PATH[kind]}/${id}`} className="font-black text-ocean underline-offset-2 hover:underline">{name}</Link>
);

/** Property identity, title and location fields, shared by register and edit forms. */
export function PropertyFields({ p, units, owners, entities, idPrefix = "" }: {
  p?: PropertyRow; units: Opt[]; owners: Opt[]; entities: Opt[]; idPrefix?: string;
}) {
  const id = (n: string) => `${idPrefix}${n}`;
  return (
    <>
      <Field label="Name" name="name" id={id("name")} defaultValue={p?.name} required placeholder="e.g. St. Joseph Parish church plot" className="md:col-span-2" />
      <Select label="Use" name="useType" id={id("useType")} options={opts(PROPERTY_USES)} defaultValue={p?.use_type ?? "church"} />
      <Select label="Title status" name="titleStatus" id={id("titleStatus")} defaultValue={p?.title_status ?? "freehold_title"}
        options={Object.entries(TITLE_STATUS).map(([value, t]) => ({ value, label: t.label }))} />
      <Field label="Title / L.R. number" name="titleNumber" id={id("titleNumber")} defaultValue={p?.title_number ?? ""} placeholder="e.g. LOC.4/KANGEMA/1234"
        hint="Required when a title is held." />
      <Field label="Lease term ends" name="leaseExpiry" id={id("leaseExpiry")} type="date" defaultValue={p?.lease_expiry ?? ""} hint="Leasehold titles only." />
      <Select label="County" name="county" id={id("county")} required options={counties} defaultValue={p?.county ?? "Murang'a"} />
      <Field label="Sub-county" name="subCounty" id={id("subCounty")} defaultValue={p?.sub_county ?? ""} />
      <Field label="Location / landmark" name="location" id={id("location")} defaultValue={p?.location ?? ""} className="md:col-span-2" />
      <Field label="Latitude" name="lat" id={id("lat")} defaultValue={p?.lat ?? ""} inputMode="decimal" placeholder="e.g. -0.7210" />
      <Field label="Longitude" name="lng" id={id("lng")} defaultValue={p?.lng ?? ""} inputMode="decimal" placeholder="e.g. 37.1526" />
      <Field label="Area" name="area" id={id("area")} defaultValue={p?.area ? String(Number(p.area)) : ""} inputMode="decimal" />
      <Select label="Area unit" name="areaUnit" id={id("areaUnit")} options={opts(AREA_UNITS)} defaultValue={p?.area_unit ?? ""} placeholder="Choose..." />
      <Select label="Title holder (legal owner)" name="legalOwnerId" id={id("legalOwnerId")} defaultValue={p?.legal_owner_id} options={toOpts(owners)}
        placeholder="Not recorded" hint="The registered proprietor on the title. Never inferred from who uses the land." />
      <Select label="Books (financial entity)" name="financialEntityId" id={id("financialEntityId")} defaultValue={p?.financial_entity_id}
        options={toOpts(entities)} placeholder="Not recorded" hint="Whose fixed-asset register carries it." />
      <Select label="Custodian unit" name="custodianUnitId" id={id("custodianUnitId")} required defaultValue={p?.custodian_org_unit_id}
        options={toOpts(units)} placeholder="Choose..." hint="Who looks after and uses it day to day." />
      <Select label="Acquired by" name="acquisition" id={id("acquisition")} options={opts(ACQUISITION)} defaultValue={p?.acquisition ?? ""} placeholder="Not recorded" />
      <Field label="Acquired on" name="acquiredOn" id={id("acquiredOn")} type="date" defaultValue={p?.acquired_on ?? ""} />
      <Field label="Acquisition cost (KES)" name="acquisitionCost" id={id("acquisitionCost")} defaultValue={toMoneyInput(p?.acquisition_cost_minor)} inputMode="decimal" />
      <Field label="Encumbrances" name="encumbrances" id={id("encumbrances")} defaultValue={p?.encumbrances ?? ""} placeholder="Charges, cautions, easements, court orders"
        className="md:col-span-2" />
      <Field label="Notes" name="notes" id={id("notes")} defaultValue={p?.notes ?? ""} className="md:col-span-2" />
    </>
  );
}

/** Institution fields; the school / health blocks appear only for that kind. */
export function InstitutionFields({ kind, i, units, owners, properties, idPrefix = "" }: {
  kind: InstitutionKind; i?: InstitutionRow; units: Opt[]; owners: Opt[]; properties: Opt[]; idPrefix?: string;
}) {
  const id = (n: string) => `${idPrefix}${n}`;
  return (
    <>
      <Field label="Name" name="name" id={id("name")} defaultValue={i?.name} required className="md:col-span-2" />
      <Select label="Category" name="category" id={id("category")} required options={opts(CATEGORIES[kind])} defaultValue={i?.category} placeholder="Choose..." />
      <Select label="Ownership" name="ownership" id={id("ownership")} options={opts(OWNERSHIP)}
        defaultValue={i?.ownership ?? (kind === "other" ? "church_owned" : "public_sponsored")} />
      <Select label="Owner (registered)" name="ownerLegalEntityId" id={id("ownerLegalEntityId")} defaultValue={i?.owner_legal_entity_id}
        options={toOpts(owners)} placeholder="Not a registered owner" />
      <Field label="Owner (other)" name="ownerName" id={id("ownerName")} defaultValue={i?.owner_name ?? ""}
        placeholder={kind === "other" ? "e.g. a religious congregation" : "e.g. Government of Kenya"} hint="Use one of the two owner fields." />
      <Select label="Sponsor (registered)" name="sponsorLegalEntityId" id={id("sponsorLegalEntityId")} defaultValue={i?.sponsor_legal_entity_id}
        options={toOpts(owners)} placeholder="Not a registered sponsor" />
      <Field label="Sponsor (other)" name="sponsorName" id={id("sponsorName")} defaultValue={i?.sponsor_name ?? ""} hint="Required for public, Church-sponsored institutions." />
      <Field label="Operator / manager" name="operatorName" id={id("operatorName")} defaultValue={i?.operator_name ?? ""}
        placeholder={kind === "school" ? "e.g. Board of Management" : "e.g. Sisters of Mercy"} />
      <Select label="Reports to (unit)" name="reportingUnitId" id={id("reportingUnitId")} required defaultValue={i?.reporting_org_unit_id}
        options={toOpts(units)} placeholder="Choose..." />
      <Select label="On property" name="propertyId" id={id("propertyId")} defaultValue={i?.property_id} options={toOpts(properties)} placeholder="Not linked" />
      <Field label="Registration / licence no." name="registrationNumber" id={id("registrationNumber")} defaultValue={i?.registration_number ?? ""}
        placeholder={kind === "health" ? "KMHFR / KMPDC number" : kind === "school" ? "MoE registration number" : ""} />
      <Field label="Regulator" name="regulator" id={id("regulator")} defaultValue={i?.regulator ?? ""}
        placeholder={kind === "health" ? "e.g. KMPDC" : kind === "school" ? "e.g. Ministry of Education" : ""} />
      <Select label="County" name="county" id={id("county")} required options={counties} defaultValue={i?.county ?? "Murang'a"} />
      <Field label="Location / landmark" name="location" id={id("location")} defaultValue={i?.location ?? ""} />
      <Field label="Latitude" name="lat" id={id("lat")} defaultValue={i?.lat ?? ""} inputMode="decimal" />
      <Field label="Longitude" name="lng" id={id("lng")} defaultValue={i?.lng ?? ""} inputMode="decimal" />
      <Field label="Head's title" name="headTitle" id={id("headTitle")} defaultValue={i?.head_title ?? ""}
        placeholder={kind === "school" ? "Principal / Head teacher" : kind === "health" ? "Medical Superintendent" : "Director"} />
      <Field label="Head's name" name="headName" id={id("headName")} defaultValue={i?.head_name ?? ""} />
      <Field label="Phone" name="phone" id={id("phone")} defaultValue={i?.phone ?? ""} inputMode="tel" />
      <Field label="Email" name="email" id={id("email")} type="email" defaultValue={i?.email ?? ""} />
      <Field label="Year established" name="establishedYear" id={id("establishedYear")} defaultValue={i?.established_year ?? ""} inputMode="numeric" />
      {kind === "school" && (
        <>
          <Select label="Gender" name="gender" id={id("gender")} options={opts(SCHOOL_GENDER)} defaultValue={i?.gender ?? ""} placeholder="Choose..." />
          <Select label="Boarding" name="boarding" id={id("boarding")} options={opts(SCHOOL_BOARDING)} defaultValue={i?.boarding ?? ""} placeholder="Choose..." />
          <Select label="Curriculum" name="curriculum" id={id("curriculum")} options={opts(SCHOOL_CURRICULUM)} defaultValue={i?.curriculum ?? ""} placeholder="Choose..." />
        </>
      )}
      {kind === "health" && (
        <>
          <Select label="KEPH level" name="kephLevel" id={id("kephLevel")} defaultValue={i?.keph_level != null ? String(i.keph_level) : ""} placeholder="Choose..."
            options={[2, 3, 4, 5, 6].map((n) => ({ value: String(n), label: `Level ${n}` }))} />
          <Field label="Beds" name="beds" id={id("beds")} defaultValue={i?.beds ?? ""} inputMode="numeric" />
          <Select label="SHA status" name="shaStatus" id={id("shaStatus")} defaultValue={i?.sha_status ?? ""} placeholder="Choose..."
            options={Object.entries(SHA_STATUS).map(([value, s]) => ({ value, label: s.label }))} />
        </>
      )}
      <Field label="Notes" name="notes" id={id("notes")} defaultValue={i?.notes ?? ""} className="md:col-span-2" />
    </>
  );
}

/** Fields of a new (or renewal) document. `subjects` are "property:<id>" / "institution:<id>" options. */
export function DocumentFields({ docTypes, subjects, fixedSubject, idPrefix = "doc-" }: {
  docTypes: "property" | InstitutionKind; subjects?: { value: string; label: string }[]; fixedSubject?: string; idPrefix?: string;
}) {
  const id = (n: string) => `${idPrefix}${n}`;
  return (
    <>
      {fixedSubject ? <input type="hidden" name="subject" value={fixedSubject} />
        : <Select label="For" name="subject" id={id("subject")} required options={subjects ?? []} placeholder="Choose..." className="md:col-span-2" />}
      <Select label="Document" name="docType" id={id("docType")} required options={opts(DOC_TYPES[docTypes])} placeholder="Choose..." />
      <Field label="Reference / number" name="referenceNo" id={id("referenceNo")} />
      <Field label="Issued by" name="issuer" id={id("issuer")} />
      <Field label="Issued on" name="issuedOn" id={id("issuedOn")} type="date" />
      <Field label="Expires on" name="expiresOn" id={id("expiresOn")} type="date" hint="Leave blank if it does not expire." />
      <Field label="Amount (KES)" name="amount" id={id("amount")} inputMode="decimal" hint="Sum insured, rates paid, fee, if any." />
      <Field label="Original kept at" name="custody" id={id("custody")} placeholder="e.g. Curia strongroom, bank safe custody" />
      <Field label="Notes" name="notes" id={id("notes")} />
    </>
  );
}
