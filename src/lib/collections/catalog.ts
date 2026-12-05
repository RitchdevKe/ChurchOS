/**
 * Collections reference lists, shared by server pages and the offline
 * capture screen (no server imports here).
 */
export const BATCH_STATUS: Record<string, { label: string; tone: "mint" | "ocean" | "amber" | "grey" }> = {
  draft: { label: "Draft", tone: "grey" },
  submitted: { label: "Submitted for verification", tone: "amber" },
  returned: { label: "Returned for correction", tone: "amber" },
  verified: { label: "Verified", tone: "ocean" },
  posted: { label: "Posted", tone: "mint" },
  cancelled: { label: "Cancelled", tone: "grey" },
};

export const METHODS: Record<string, string> = { cash: "Cash", mpesa: "M-Pesa", bank: "Bank deposit", cheque: "Cheque" };
export type Method = keyof typeof METHODS;

export const CATEGORY_KINDS: Record<string, string> = {
  offertory: "Offertory", tithe: "Tithe", thanksgiving: "Thanksgiving", special: "Special collection",
  donation: "Donation", harambee: "Harambee / fundraising", other: "Other",
};

/** Where each batch is in its journey, as the capture screen shows it. */
export const SYNC_LABEL: Record<string, string> = {
  local: "Saved on this device only",
  syncing: "Sending...",
  synced: "Saved to the server (draft)",
  duplicate: "Possible duplicate: check before sending",
  conflict: "Changed on the server: this device copy was not applied",
  error: "Not sent: will retry",
};

/** A batch as the capture screen keeps it on the device and sends it. */
export type DeviceLine = { categoryId: string; method: string; amount: string; reference: string };
export type DeviceBatch = {
  clientRef: string; orgUnitId: string; collectionDate: string; service: string; countedBy: string; notes: string;
  lines: DeviceLine[]; savedAt: string; capturedOffline: boolean;
};
export type SyncResult =
  | { status: "synced" | "submitted"; serverId: string; number: string | null; serverStatus: string; message: string }
  | { status: "duplicate"; message: string; existing: { number: string | null; status: string; total: string } }
  | { status: "conflict"; serverId: string; serverStatus: string; number: string | null; message: string }
  | { status: "error"; message: string };

/** KES text -> minor units, or null when invalid. "1,250.50" -> 125050. */
export function toMinor(s: string): bigint | null {
  const t = s.replace(/,/g, "").trim();
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(t)) return null;
  const [w, f = ""] = t.split(".");
  return BigInt(w) * 100n + BigInt(f.padEnd(2, "0"));
}

export const kesMinor = (m: string | bigint | number) => {
  const v = BigInt(m);
  return `${(v / 100n).toLocaleString("en-KE")}.${String(v % 100n).padStart(2, "0")}`;
};
