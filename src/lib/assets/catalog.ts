/**
 * Labels and reference lists for the Assets module (properties and
 * institutions). Institutions are registered and overseen only: indicators
 * are aggregate counts, never student or patient records (blueprint rule).
 */

export const KENYA_COUNTIES = [
  "Baringo", "Bomet", "Bungoma", "Busia", "Elgeyo-Marakwet", "Embu", "Garissa", "Homa Bay", "Isiolo", "Kajiado",
  "Kakamega", "Kericho", "Kiambu", "Kilifi", "Kirinyaga", "Kisii", "Kisumu", "Kitui", "Kwale", "Laikipia", "Lamu",
  "Machakos", "Makueni", "Mandera", "Marsabit", "Meru", "Migori", "Mombasa", "Murang'a", "Nairobi", "Nakuru", "Nandi",
  "Narok", "Nyamira", "Nyandarua", "Nyeri", "Samburu", "Siaya", "Taita-Taveta", "Tana River", "Tharaka-Nithi",
  "Trans Nzoia", "Turkana", "Uasin Gishu", "Vihiga", "Wajir", "West Pokot",
] as const;

export const PROPERTY_USES: Record<string, string> = {
  church: "Church / chapel", rectory: "Rectory / presbytery", convent: "Convent / religious house", school: "School land",
  health: "Health facility land", institution: "Other institution", office: "Offices", commercial: "Commercial / rental",
  residential: "Residential / staff housing", agricultural: "Farm / agricultural", cemetery: "Cemetery", vacant: "Vacant land",
  mixed: "Mixed use",
};

export const TITLE_STATUS: Record<string, { label: string; tone: "mint" | "ocean" | "amber" | "grey" }> = {
  freehold_title: { label: "Freehold title held", tone: "mint" },
  leasehold_title: { label: "Leasehold title held", tone: "mint" },
  allotment_letter: { label: "Allotment letter only", tone: "amber" },
  sale_agreement: { label: "Sale agreement only", tone: "amber" },
  transfer_pending: { label: "Transfer in progress", tone: "ocean" },
  community_land: { label: "Community land (consent)", tone: "ocean" },
  no_documents: { label: "No documents", tone: "amber" },
  disputed: { label: "Disputed / in court", tone: "amber" },
};
export const TENURE_GAP = new Set(["allotment_letter", "sale_agreement", "no_documents", "disputed"]);

export const ACQUISITION: Record<string, string> = {
  purchase: "Purchase", donation: "Donation / gift", government_allotment: "Government allotment",
  bequest: "Bequest", community_grant: "Community grant", other: "Other",
};

export const PROPERTY_STATUS: Record<string, { label: string; tone: "mint" | "ocean" | "amber" | "grey" }> = {
  active: { label: "In use", tone: "mint" }, under_development: { label: "Under development", tone: "ocean" },
  idle: { label: "Idle", tone: "amber" }, encroached: { label: "Encroached", tone: "amber" }, disposed: { label: "Disposed", tone: "grey" },
};

export const AREA_UNITS: Record<string, string> = { acres: "acres", hectares: "hectares", sq_m: "m²" };

export type InstitutionKind = "school" | "health" | "other";
export const KIND_PATH: Record<InstitutionKind, string> = { school: "schools", health: "health", other: "institutions" };
export const KIND_LABEL: Record<InstitutionKind, string> = { school: "School", health: "Health facility", other: "Institution" };

export const CATEGORIES: Record<InstitutionKind, Record<string, string>> = {
  school: {
    ecde: "ECDE / pre-primary", primary: "Primary school", junior: "Junior school", senior: "Senior / secondary school",
    comprehensive: "Comprehensive (pre-primary to junior)", special_needs: "Special needs school", tvet: "TVET / vocational",
    college: "College", university: "University",
  },
  health: {
    dispensary: "Dispensary (level 2)", health_centre: "Health centre (level 3)", mission_hospital: "Mission hospital",
    sub_county_hospital: "Level 4 hospital", county_referral: "Level 5 referral hospital", national_referral: "Level 6 referral hospital",
    medical_clinic: "Medical clinic", nursing_home: "Nursing / maternity home", rehabilitation: "Rehabilitation centre",
  },
  other: {
    childrens_home: "Children's home (CCI)", seminary: "Seminary / formation house", retreat_centre: "Retreat / pastoral centre",
    social_centre: "Social / community centre", elderly_home: "Home for the elderly", media: "Media (radio, print)",
    hostel: "Hostel / guest house", farm_enterprise: "Farm / enterprise", other: "Other",
  },
};

export const OWNERSHIP: Record<string, string> = {
  public_sponsored: "Public, Church-sponsored", church_owned: "Church-owned (private)", congregation_owned: "Owned by a religious congregation",
  partnership: "Partnership / PPP", other: "Other",
};

export const INSTITUTION_STATUS: Record<string, { label: string; tone: "mint" | "ocean" | "amber" | "grey" }> = {
  operational: { label: "Operational", tone: "mint" }, under_construction: { label: "Under construction", tone: "ocean" },
  suspended: { label: "Suspended", tone: "amber" }, closed: { label: "Closed", tone: "grey" },
};

export const SCHOOL_GENDER: Record<string, string> = { mixed: "Mixed", boys: "Boys", girls: "Girls" };
export const SCHOOL_BOARDING: Record<string, string> = { day: "Day", boarding: "Boarding", day_boarding: "Day & boarding" };
export const SCHOOL_CURRICULUM: Record<string, string> = { cbc: "CBC", "844": "8-4-4 (phasing out)", international: "International", tvet: "TVET (CBET)" };
export const SHA_STATUS: Record<string, { label: string; tone: "mint" | "ocean" | "amber" | "grey" }> = {
  contracted: { label: "SHA contracted", tone: "mint" }, accredited: { label: "Accredited, not contracted", tone: "ocean" },
  pending: { label: "Application pending", tone: "amber" }, not_accredited: { label: "Not accredited", tone: "amber" },
};

/** Documents per subject. Title evidence is never deleted; a renewal is a new record. */
export const DOC_TYPES: Record<"property" | InstitutionKind, Record<string, string>> = {
  property: {
    title_deed: "Title deed", certificate_of_lease: "Certificate of lease", allotment_letter: "Allotment letter",
    sale_agreement: "Sale agreement", official_search: "Official search", survey_map: "Survey map / beacon certificate",
    rates_clearance: "Land rates clearance", land_rent: "Land rent receipt", building_approval: "Building plan approval",
    occupation_certificate: "Occupation certificate", insurance_policy: "Property insurance policy", valuation_report: "Valuation report",
  },
  school: {
    moe_registration: "Ministry of Education registration", sponsorship_instrument: "Sponsorship instrument / agreement",
    public_health: "Public health certificate", fire_safety: "Fire safety certificate", food_handling: "Food handlers' certificates",
    transport_inspection: "School bus inspection", insurance_policy: "Insurance policy", nema_licence: "NEMA licence",
  },
  health: {
    kmpdc_licence: "KMPDC facility licence", ppb_licence: "Pharmacy and Poisons Board licence", sha_contract: "SHA contract",
    nck_licence: "Nursing Council (NCK) licence", knra_licence: "Radiation (KNRA) licence", nema_waste: "NEMA waste licence",
    public_health: "Public health certificate", fire_safety: "Fire safety certificate", insurance_policy: "Insurance policy (incl. malpractice)",
  },
  other: {
    registration_certificate: "Registration certificate", cci_registration: "CCI registration (children's homes)",
    ca_licence: "Communications Authority licence (media)", public_health: "Public health certificate",
    fire_safety: "Fire safety certificate", insurance_policy: "Insurance policy",
  },
};
export const ALL_DOC_TYPES = [...new Set(Object.values(DOC_TYPES).flatMap((d) => Object.keys(d)))];
export const docLabel = (code: string) => {
  for (const d of Object.values(DOC_TYPES)) if (d[code]) return d[code];
  return code;
};
export const EXPIRY_WARNING_DAYS = 60;

/** Aggregate indicators per kind (counts per period, never individuals). */
export const METRICS: Record<InstitutionKind, Record<string, string>> = {
  school: {
    enrolment_total: "Enrolment (total)", enrolment_girls: "Enrolment (girls)", enrolment_boys: "Enrolment (boys)",
    teachers_tsc: "Teachers (TSC)", teachers_bom: "Teachers (board employed)", support_staff: "Support staff", classrooms: "Classrooms",
  },
  health: {
    beds: "Beds", outpatient_visits: "Outpatient visits", admissions: "Admissions", deliveries: "Deliveries",
    clinical_staff: "Clinical staff", other_staff: "Other staff",
  },
  other: { residents: "Residents / beneficiaries", staff: "Staff", capacity: "Capacity" },
};

export type DocState = "valid" | "expiring" | "expired" | "no_expiry";
export const DOC_STATE: Record<DocState, { label: string; tone: "mint" | "ocean" | "amber" | "grey" }> = {
  valid: { label: "Valid", tone: "mint" }, expiring: { label: "Expiring soon", tone: "amber" },
  expired: { label: "Expired", tone: "amber" }, no_expiry: { label: "No expiry", tone: "ocean" },
};
export function docState(today: string, expiresOn: string | null): DocState {
  if (!expiresOn) return "no_expiry";
  if (expiresOn < today) return "expired";
  const days = Math.round((Date.parse(expiresOn) - Date.parse(today)) / 86_400_000);
  return days <= EXPIRY_WARNING_DAYS ? "expiring" : "valid";
}

/** Annualised rent in minor units. */
export const annualRent = (rentMinor: string | bigint, frequency: string) =>
  BigInt(rentMinor) * (frequency === "monthly" ? 12n : frequency === "quarterly" ? 4n : 1n);
export const RENT_FREQ: Record<string, string> = { monthly: "per month", quarterly: "per quarter", annual: "per year" };
export const VALUATION_METHOD: Record<string, string> = {
  registered_valuer: "Registered valuer", government_valuation: "Government valuation roll", acquisition_cost: "Acquisition cost", estimate: "Internal estimate",
};
