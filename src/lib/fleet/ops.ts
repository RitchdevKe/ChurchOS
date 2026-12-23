/**
 * Fleet operations: labels and the pure rules behind trips, drivers, fuel,
 * servicing and inspection (no database access here, so they are unit-tested).
 */
import { daysBetween } from "@/lib/fleet/catalog";

type Tone = "mint" | "ocean" | "amber" | "grey";

export const TRIP_STATUS: Record<string, { label: string; tone: Tone }> = {
  requested: { label: "Waiting for HOD", tone: "ocean" },
  hod_approved: { label: "Waiting for transport", tone: "ocean" },
  approved: { label: "Approved", tone: "mint" },
  rejected: { label: "Rejected", tone: "grey" },
  in_progress: { label: "On the road", tone: "amber" },
  completed: { label: "Completed", tone: "mint" },
  cancelled: { label: "Cancelled", tone: "grey" },
};

export const LICENCE_CLASSES: Record<string, string> = {
  A1: "A1 Moped", A2: "A2 Motorcycle (light)", A3: "A3 Motorcycle", B: "B Light vehicle", C1: "C1 Light truck", C: "C Medium truck",
  CE: "CE Heavy truck with trailer", D1: "D1 Van (PSV)", D2: "D2 Minibus", D3: "D3 Bus", G: "G Plant / industrial",
};

/**
 * Licence classes that may drive a vehicle. A higher passenger or truck class
 * covers the lower ones in its group.
 * ASSUMPTION (to confirm with NTSA / the Diocese's insurer): minibuses and
 * buses need a D class by seating (driver included in `seats`); lorries a C class.
 */
export function classesFor(bodyType: string | null, seats: number | null): string[] {
  if (bodyType === "motorcycle") return ["A1", "A2", "A3"];
  if (bodyType === "minibus" || bodyType === "bus") {
    const pax = Math.max((seats ?? 0) - 1, 0);
    return pax <= 14 ? ["D1", "D2", "D3"] : pax <= 32 ? ["D2", "D3"] : ["D3"];
  }
  if (bodyType === "lorry") return ["C1", "C", "CE"];
  return ["B"];
}
export const licenceCovers = (held: string[], bodyType: string | null, seats: number | null) =>
  classesFor(bodyType, seats).some((c) => held.includes(c));
export const requiredClassLabel = (bodyType: string | null, seats: number | null) => classesFor(bodyType, seats)[0];

export const PAYMENT_METHODS: Record<string, string> = {
  cash: "Cash", mpesa: "M-Pesa", card: "Card", fuel_card: "Fuel card", account: "Station account",
};
export const SERVICE_KINDS: Record<string, string> = {
  routine_service: "Routine service", repair: "Repair", tyres: "Tyres", battery: "Battery", brakes: "Brakes", bodywork: "Bodywork", other: "Other",
};
export const COMPLIANCE_KINDS: Record<string, string> = {
  ntsa_inspection: "NTSA inspection", speed_governor: "Speed governor certificate", psv_licence: "PSV / TLB licence",
  county_permit: "County parking permit", advertising_permit: "Advertising permit", other: "Other",
};
/**
 * Documents a vehicle must hold, by usage class.
 * ASSUMPTION (to confirm): commercial vehicles need a valid NTSA inspection;
 * PSVs also a speed governor certificate and a PSV licence.
 */
export const REQUIRED_COMPLIANCE: Record<string, string[]> = {
  private: [], commercial: ["ntsa_inspection"], psv: ["ntsa_inspection", "speed_governor", "psv_licence"],
};

export const EXPIRY_WINDOW_DAYS = 30;
export type ExpiryState = "valid" | "expiring" | "expired" | "missing";
export const EXPIRY_STATE: Record<ExpiryState, { label: string; tone: Tone }> = {
  valid: { label: "Valid", tone: "mint" }, expiring: { label: "Expiring soon", tone: "amber" },
  expired: { label: "Expired", tone: "amber" }, missing: { label: "None on record", tone: "grey" },
};
export function expiryState(today: string, expiresOn: string | null | undefined): ExpiryState {
  if (!expiresOn) return "missing";
  const d = daysBetween(today, expiresOn);
  return d < 0 ? "expired" : d <= EXPIRY_WINDOW_DAYS ? "expiring" : "valid";
}

// ---------------------------------------------------------------------------
// Fuel consumption
// ---------------------------------------------------------------------------
export type Fill = { id: string; at: string | Date; odometer: number; litres: number; fullTank: boolean };
export type Consumption = { perFill: Map<string, number>; average: number | null; distance: number; litres: number; unusual: Set<string> };

/**
 * km per litre between full-tank fills: the distance since the previous full
 * fill over all litres bought after it (partial fills included). A segment more
 * than 25% off the vehicle's average is flagged (possible leak, theft or a
 * mistyped odometer), once there are at least three segments to compare.
 */
export function consumption(fills: Fill[]): Consumption {
  const sorted = [...fills].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  const perFill = new Map<string, number>();
  let prevFull: Fill | null = null, litresSince = 0, distance = 0, litres = 0;
  for (const f of sorted) {
    if (prevFull) litresSince += f.litres;
    if (f.fullTank) {
      if (prevFull && litresSince > 0 && f.odometer > prevFull.odometer) {
        const km = f.odometer - prevFull.odometer;
        perFill.set(f.id, Math.round((km / litresSince) * 10) / 10);
        distance += km; litres += litresSince;
      }
      prevFull = f; litresSince = 0;
    }
  }
  const average = litres > 0 ? Math.round((distance / litres) * 10) / 10 : null;
  const unusual = new Set<string>();
  if (average && perFill.size >= 3) for (const [id, v] of perFill) if (Math.abs(v - average) / average > 0.25) unusual.add(id);
  return { perFill, average, distance, litres: Math.round(litres * 100) / 100, unusual };
}

// ---------------------------------------------------------------------------
// Service due
// ---------------------------------------------------------------------------
export type DueState = "ok" | "soon" | "overdue" | "unknown";
export const DUE_STATE: Record<DueState, { label: string; tone: Tone }> = {
  ok: { label: "Up to date", tone: "mint" }, soon: { label: "Due soon", tone: "amber" },
  overdue: { label: "Overdue", tone: "amber" }, unknown: { label: "No schedule", tone: "grey" },
};
export const DUE_SOON_KM = 1000;
export const DUE_SOON_DAYS = 30;

export function addMonths(iso: string, months: number) {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), Math.min(d, last))).toISOString().slice(0, 10);
}

/**
 * When the next routine service is due: the due date or reading written on the
 * last service, otherwise the last service plus the vehicle's interval. Due by
 * whichever comes first.
 */
export function serviceDue(o: {
  today: string; odometer: number | null; intervalKm: number | null; intervalMonths: number | null;
  last: { date: string; odometer: number; nextDueDate: string | null; nextDueKm: number | null } | null;
}): { state: DueState; dueKm: number | null; dueDate: string | null; kmLeft: number | null; daysLeft: number | null } {
  const { last } = o;
  if (!last) return { state: "unknown", dueKm: null, dueDate: null, kmLeft: null, daysLeft: null };
  const dueKm = last.nextDueKm ?? (o.intervalKm ? last.odometer + o.intervalKm : null);
  const dueDate = last.nextDueDate ?? (o.intervalMonths ? addMonths(last.date, o.intervalMonths) : null);
  if (dueKm == null && dueDate == null) return { state: "unknown", dueKm, dueDate, kmLeft: null, daysLeft: null };
  const kmLeft = dueKm != null && o.odometer != null ? dueKm - o.odometer : null;
  const daysLeft = dueDate ? daysBetween(o.today, dueDate) : null;
  const state: DueState = (kmLeft != null && kmLeft < 0) || (daysLeft != null && daysLeft < 0) ? "overdue"
    : (kmLeft != null && kmLeft <= DUE_SOON_KM) || (daysLeft != null && daysLeft <= DUE_SOON_DAYS) ? "soon" : "ok";
  return { state, dueKm, dueDate, kmLeft, daysLeft };
}

/** "2026-12-05T08:30" typed in the tenant's time zone, as an ISO instant. */
export function localToIso(local: string, timeZone: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return null;
  const guess = new Date(`${local}:00Z`);
  const name = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" }).formatToParts(guess)
    .find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(name);
  const offset = m ? `${m[1]}${m[2]}:${m[3] ?? "00"}` : "+00:00";
  const d = new Date(`${local}:00${offset}`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** An instant as "YYYY-MM-DDTHH:mm" in the tenant's time zone (for datetime-local inputs). */
export function isoToLocal(at: Date | string, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(at)).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
/** Fuel gauge in eighths of a tank, as the driver reads it. */
export const FUEL_LEVELS = ["Empty", "1/8", "1/4", "3/8", "1/2", "5/8", "3/4", "7/8", "Full"];
export const fuelLevel = (n: number | null | undefined) => (n == null ? "Not recorded" : FUEL_LEVELS[n]);

/** The calendar date of an instant in the tenant's time zone. */
export const dateIn = (at: Date | string, timeZone: string) => isoToLocal(at, timeZone).slice(0, 10);
