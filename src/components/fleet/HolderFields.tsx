"use client";

import { useState } from "react";
import { inputCls, labelCls } from "@/components/ui";
import { HOLDER_KINDS, UNALLOCATED_REASONS } from "@/lib/fleet/catalog";

type Opt = { value: string; label: string };

/**
 * Who will hold a vehicle: a unit (and optionally a person), an institution (it reports to a parish,
 * which keeps oversight with the Diocese), or nobody (unallocated, with the reason).
 */
export function HolderFields({ units, institutions, associations = [], persons, idPrefix, defaultKind = "unit" }: {
  units: Opt[]; institutions: Opt[]; associations?: Opt[]; persons: Opt[]; idPrefix: string; defaultKind?: string;
}) {
  const [kind, setKind] = useState(defaultKind);
  const id = (s: string) => `${idPrefix}${s}`;
  const select = (name: string, label: string, options: Opt[], placeholder: string, required = false) => (
    <div>
      <label className={labelCls} htmlFor={id(name)}>{label}</label>
      <select id={id(name)} name={name} required={required} defaultValue="" className={inputCls}>
        <option value="">{placeholder}</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  );
  return (
    <>
      <div>
        <label className={labelCls} htmlFor={id("holderKind")}>Held by</label>
        <select id={id("holderKind")} name="holderKind" value={kind} onChange={(e) => setKind(e.target.value)} className={inputCls}>
          {Object.entries(HOLDER_KINDS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      {kind === "unit" && select("orgUnitId", "Unit", units, "Choose...", true)}
      {kind === "institution" && select("institutionId", "Institution", institutions, "Choose...", true)}
      {kind === "association" && select("associationId", "Association", associations, "Choose...", true)}
      {kind !== "unallocated" && select("personId", kind === "unit" ? "Custodian person (optional)" : "Person in charge (optional)", persons, "None (pool vehicle)")}
      {kind === "unallocated" && (
        <div>
          {select("unallocatedReason", "Why it is unallocated", Object.entries(UNALLOCATED_REASONS).map(([value, label]) => ({ value, label })), "Choose...", true)}
          <p className="mt-1 text-xs text-ink/60">The vehicle returns to the Diocese until it is allocated. It cannot be booked for trips meanwhile.</p>
        </div>
      )}
      {kind === "association" && (
        <p className="text-xs text-ink/60 sm:col-span-2">The association holds and uses it, and may hire it out (Associations &amp; leasing); its parish or the Diocese and the Financial Administrator keep oversight.</p>
      )}
      {kind === "institution" && (
        <p className="text-xs text-ink/60 sm:col-span-2">The institution holds and uses it; the parish it reports to and the Diocesan Financial Administrator keep oversight.</p>
      )}
    </>
  );
}
