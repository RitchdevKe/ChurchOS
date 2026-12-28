import { PartySelect } from "@/components/PartySelect";
import { inputCls, labelCls, Field } from "@/components/ui";
import { BODY_TYPES, FUEL_TYPES, USAGE_LABELS } from "@/lib/fleet/catalog";
import type { VehicleRow } from "@/lib/fleet/queries";

export function Select({ label, name, options, defaultValue, required, placeholder, id, className, hint }: {
  label: string; name: string; options: { value: string; label: string }[]; defaultValue?: string | null; required?: boolean;
  placeholder?: string; id?: string; className?: string; hint?: string;
}) {
  const fid = id ?? name;
  return (
    <div className={className}>
      <label className={labelCls} htmlFor={fid}>{label}</label>
      <select id={fid} name={name} defaultValue={defaultValue ?? ""} required={required} className={inputCls}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      {hint && <p className="mt-1 text-xs text-ink/60">{hint}</p>}
    </div>
  );
}

export const opts = (r: Record<string, string>) => Object.entries(r).map(([value, label]) => ({ value, label }));
export const toMoneyInput = (minor: string | null | undefined) =>
  minor == null ? "" : (Number(BigInt(minor)) / 100).toFixed(2).replace(/\.00$/, "");

/** Vehicle identity and acquisition fields, shared by register and edit forms. */
export function VehicleFields({ v, owners, entities, idPrefix = "" }: {
  v?: VehicleRow; owners: { id: string; name: string }[]; entities: { id: string; name: string }[]; idPrefix?: string;
}) {
  const id = (n: string) => `${idPrefix}${n}`;
  return (
    <>
      <Field label="Make" name="make" id={id("make")} defaultValue={v?.make} required placeholder="e.g. Toyota" />
      <Field label="Model" name="model" id={id("model")} defaultValue={v?.model} required placeholder="e.g. Land Cruiser Prado" />
      <Field label="Year of manufacture" name="year" id={id("year")} defaultValue={v?.year_of_manufacture} required inputMode="numeric" placeholder="e.g. 2019" />
      <Select label="Usage" name="usageClass" id={id("usageClass")} options={opts(USAGE_LABELS)} defaultValue={v?.usage_class ?? "private"} />
      <Select label="Body type" name="bodyType" id={id("bodyType")} options={opts(BODY_TYPES)} defaultValue={v?.body_type} placeholder="Choose..." />
      <Select label="Fuel" name="fuelType" id={id("fuelType")} options={opts(FUEL_TYPES)} defaultValue={v?.fuel_type} placeholder="Choose..." />
      <Field label="Engine (cc)" name="engineCc" id={id("engineCc")} defaultValue={v?.engine_cc ?? ""} inputMode="numeric" />
      <Field label="Seats" name="seats" id={id("seats")} defaultValue={v?.seats ?? ""} inputMode="numeric" />
      <Field label="Colour" name="colour" id={id("colour")} defaultValue={v?.colour ?? ""} />
      <Field label="Chassis / VIN" name="chassisNo" id={id("chassisNo")} defaultValue={v?.chassis_no ?? ""} />
      <Field label="Engine number" name="engineNo" id={id("engineNo")} defaultValue={v?.engine_no ?? ""} />
      <Field label="Purchase date" name="purchaseDate" id={id("purchaseDate")} type="date" defaultValue={v?.purchase_date ?? ""} />
      <Field label="Purchase value (KES)" name="purchaseValue" id={id("purchaseValue")} defaultValue={toMoneyInput(v?.purchase_value_minor)} inputMode="decimal" />
      <PartySelect use="vehicles" label={v?.supplier && !v.party_id ? `Supplier / dealer (typed: ${v.supplier})` : "Supplier / dealer"} name="supplier" id={id("supplier")} defaultValue={v?.party_id} />
      <Select label="Legal owner (logbook)" name="legalOwnerId" id={id("legalOwnerId")} defaultValue={v?.legal_owner_id}
        options={owners.map((o) => ({ value: o.id, label: o.name }))} placeholder="Not recorded" hint="Who holds the logbook. Not inferred from custody." />
      <Select label="Books (financial entity)" name="financialEntityId" id={id("financialEntityId")} defaultValue={v?.financial_entity_id}
        options={entities.map((o) => ({ value: o.id, label: o.name }))} placeholder="Not recorded" hint="Whose fixed-asset register carries it." />
      <Field label="Notes" name="notes" id={id("notes")} defaultValue={v?.notes ?? ""} className="md:col-span-2" />
    </>
  );
}
