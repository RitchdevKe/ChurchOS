/** Labels and workflow definitions for Fleet. */

export const kes = (minor: string | bigint | null | undefined) => {
  if (minor == null || minor === "") return "-";
  const v = BigInt(minor);
  const cents = v % 100n;
  return `KES ${(v / 100n).toLocaleString("en-KE")}${cents ? "." + String(cents).padStart(2, "0") : ""}`;
};

/** "kda123a" / "KDA  123A" → "KDA 123A". */
export function normalisePlate(input: string) {
  return input.toUpperCase().replace(/[^A-Z0-9 ]/g, "").replace(/\s+/g, " ").trim();
}

export const VEHICLE_STATUS: Record<string, { label: string; tone: "mint" | "ocean" | "amber" | "grey" }> = {
  active: { label: "In use", tone: "mint" },
  in_repair: { label: "In repair", tone: "amber" },
  grounded: { label: "Grounded", tone: "amber" },
  stolen: { label: "Stolen", tone: "amber" },
  written_off: { label: "Written off", tone: "grey" },
  disposed: { label: "Disposed", tone: "grey" },
};

export const BODY_TYPES: Record<string, string> = {
  saloon: "Saloon", station_wagon: "Station wagon", suv: "SUV", double_cab: "Double cab pick-up",
  single_cab: "Single cab pick-up", van: "Van", minibus: "Minibus", bus: "Bus", lorry: "Lorry", motorcycle: "Motorcycle", other: "Other",
};
export const FUEL_TYPES: Record<string, string> = { petrol: "Petrol", diesel: "Diesel", hybrid: "Hybrid", electric: "Electric", other: "Other" };
export const USAGE_LABELS: Record<string, string> = { private: "Private", commercial: "Commercial (own goods)", psv: "PSV" };
export const COVER_LABELS: Record<string, string> = {
  comprehensive: "Comprehensive", tpft: "Third party, fire & theft", tpo: "Third party only",
};
export const VALUATION_METHODS: Record<string, string> = {
  valuer_report: "Valuer's report", insurer_assessment: "Insurer's assessment",
  purchase_price: "Purchase price", market_estimate: "Market estimate",
};

/** Insurance standing of a vehicle today. */
export type CoverState = "insured" | "expiring" | "expired" | "uninsured" | "cancelled";
export const COVER_STATE: Record<CoverState, { label: string; tone: "mint" | "ocean" | "amber" | "grey" }> = {
  insured: { label: "Insured", tone: "mint" },
  expiring: { label: "Expiring soon", tone: "amber" },
  expired: { label: "Expired", tone: "amber" },
  uninsured: { label: "No cover on record", tone: "amber" },
  cancelled: { label: "Cancelled", tone: "amber" },
};
export const RENEWAL_WINDOW_DAYS = 30;

export function coverState(today: string, current: { end_date: string } | null, everInsured: boolean): CoverState {
  if (current) {
    const days = daysBetween(today, current.end_date);
    return days <= RENEWAL_WINDOW_DAYS ? "expiring" : "insured";
  }
  return everInsured ? "expired" : "uninsured";
}

export function daysBetween(fromIso: string, toIso: string) {
  return Math.round((Date.parse(toIso + "T00:00:00Z") - Date.parse(fromIso + "T00:00:00Z")) / 86400_000);
}

export const INCIDENT_TYPES: Record<string, string> = {
  own_damage: "Accident - own damage", third_party_property: "Third-party property damage",
  third_party_injury: "Third-party injury", theft: "Theft or attempted theft", fire: "Fire",
  windscreen: "Windscreen", flood: "Flood or storm", other: "Other",
};

/** Documents Kenyan insurers usually ask for, by incident type. */
export const CLAIM_DOCUMENTS: Record<string, string> = {
  claim_form: "Signed claim form",
  police_abstract: "Police abstract",
  driving_licence: "Driver's licence copy",
  logbook: "Logbook copy",
  photos: "Photos of the damage",
  repair_estimate: "Repair estimate / quotation",
  assessor_report: "Assessor's report",
  discharge_voucher: "Signed discharge voucher",
  keys: "All original keys (theft)",
  ntsa_search: "NTSA search (theft / total loss)",
};
export function requiredDocuments(incident: string, totalLoss: boolean): string[] {
  const base = ["claim_form", "driving_licence", "logbook", "photos"];
  if (incident !== "windscreen") base.push("police_abstract");
  if (["own_damage", "third_party_property", "fire", "flood", "windscreen", "other"].includes(incident)) base.push("repair_estimate");
  if (incident === "theft" || totalLoss) base.push("keys", "ntsa_search");
  return base;
}

export const CLAIM_STATUS: Record<string, { label: string; tone: "mint" | "ocean" | "amber" | "grey"; step: number }> = {
  reported: { label: "Reported", tone: "ocean", step: 1 },
  submitted: { label: "Submitted to insurer", tone: "ocean", step: 2 },
  assessed: { label: "Assessed", tone: "ocean", step: 3 },
  offer_received: { label: "Offer received", tone: "amber", step: 4 },
  accepted: { label: "Offer accepted", tone: "mint", step: 5 },
  settled: { label: "Settled", tone: "mint", step: 6 },
  rejected: { label: "Rejected by insurer", tone: "grey", step: 6 },
  withdrawn: { label: "Withdrawn", tone: "grey", step: 6 },
};
export const CLAIM_STEPS = ["reported", "submitted", "assessed", "offer_received", "accepted", "settled"] as const;

/** Allowed next steps. 'accepted' is the maker-checker step (fleet.claim.approve, not the reporter). */
export const CLAIM_TRANSITIONS: Record<string, string[]> = {
  reported: ["submitted", "withdrawn"],
  submitted: ["assessed", "offer_received", "rejected", "withdrawn"],
  assessed: ["offer_received", "rejected", "withdrawn"],
  offer_received: ["accepted", "assessed", "rejected", "withdrawn"],
  accepted: ["settled"],
  settled: [], rejected: [], withdrawn: [],
};

export const CLAIM_ACTION_LABEL: Record<string, string> = {
  submitted: "Mark submitted to insurer", assessed: "Record assessment", offer_received: "Record insurer's offer",
  accepted: "Accept offer", settled: "Record settlement", rejected: "Record rejection", withdrawn: "Withdraw claim",
};

/** Kenyan public map centre (roughly the geographic centre of Kenya). */
export const KENYA_CENTER: [number, number] = [0.3, 37.9];
/** A position older than this marks the tracker as offline. */
export const OFFLINE_AFTER_HOURS = 24;

// ---------------------------------------------------------------------------
// Custody holders
// ---------------------------------------------------------------------------
export const HOLDER_KINDS: Record<string, string> = {
  unit: "A unit (parish, outstation, office)", institution: "An institution (school, hospital...)",
  association: "An association (CMA, CWA, PMC, YASA, youth)", unallocated: "Unallocated (diocesan pool)",
};
export const UNALLOCATED_REASONS: Record<string, string> = {
  new_awaiting_allocation: "New, awaiting allocation",
  custodian_deceased: "Custodian died",
  custodian_transferred: "Custodian transferred or relocated",
  custodian_abroad: "Custodian left the country",
  returned_to_diocese: "Returned to the Diocese",
  other: "Other",
};

/** Who holds a vehicle, in words: "St. Joseph School (reports to St. Joseph Parish)", "Unallocated: Custodian died". */
export function holderLabel(v: { holder_kind: string | null; custodian_unit: string | null; custodian_institution: string | null;
  custodian_association?: string | null; unallocated_reason: string | null }) {
  if (v.holder_kind === "unallocated") return `Unallocated: ${UNALLOCATED_REASONS[v.unallocated_reason ?? "other"]}`;
  if (v.holder_kind === "institution") return v.custodian_institution ?? "Institution";
  if (v.holder_kind === "association") return v.custodian_association ?? "Association";
  return v.custodian_unit ?? "-";
}
