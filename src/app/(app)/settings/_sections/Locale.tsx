import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { ActionForm } from "@/components/ActionForm";
import { Card, Field, NoAccess, ReadOnlyNote, inputCls, labelCls } from "@/components/ui";
import { updateLocale } from "../actions";

const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];
const ZONES = ["Africa/Nairobi", "Africa/Kampala", "Africa/Dar_es_Salaam", "Africa/Addis_Ababa", "Africa/Kigali", "UTC"];
const DATE_FORMATS = [
  { v: "dd/MM/yyyy", label: "04/12/2026" }, { v: "yyyy-MM-dd", label: "2026-12-04" }, { v: "d MMM yyyy", label: "4 Dec 2026" },
];

export default async function LocaleSection() {
  const ctx = await requireContext();
  if (!can(ctx.principal, "settings.general.view")) return <NoAccess />;
  const editable = can(ctx.principal, "settings.general.configure");
  const [s] = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) =>
    tx<{ timezone: string; base_currency: string; date_format: string; fy_start_month: number; labels: Record<string, string> }[]>`
      SELECT timezone, base_currency, date_format, fy_start_month, labels FROM tenant_settings`);
  const zones = ZONES.includes(s.timezone) ? ZONES : [s.timezone, ...ZONES];

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title="Locale & terminology" className="lg:col-span-2">
        <ActionForm action={updateLocale} submitLabel="Save locale" resetOnSuccess={false} readOnly={!editable} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <fieldset disabled={!editable} className="contents">
            <div><label className={labelCls} htmlFor="timezone">Timezone</label>
              <select id="timezone" name="timezone" defaultValue={s.timezone} className={inputCls}>{zones.map((z) => <option key={z}>{z}</option>)}</select></div>
            <Field label="Base currency" name="baseCurrency" defaultValue={s.base_currency} maxLength={3} hint="ISO code. Amounts are stored as exact minor units." />
            <div><label className={labelCls} htmlFor="dateFormat">Date format</label>
              <select id="dateFormat" name="dateFormat" defaultValue={s.date_format} className={inputCls}>
                {DATE_FORMATS.map((d) => <option key={d.v} value={d.v}>{d.label}</option>)}
              </select></div>
            <div><label className={labelCls} htmlFor="fyStartMonth">Financial year starts</label>
              <select id="fyStartMonth" name="fyStartMonth" defaultValue={s.fy_start_month} className={inputCls}>
                {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
              </select></div>
            <div className="hidden lg:block" />
            <div className="hidden lg:block" />
            <Field label="Name for deaneries" name="deaneryLabel" defaultValue={s.labels?.deanery ?? "Deanery"} />
            <Field label="Name for parishes" name="parishLabel" defaultValue={s.labels?.parish ?? "Parish"} />
            <Field label="Name for outstations" name="outstationLabel" defaultValue={s.labels?.outstation ?? "Outstation"}
              hint="E.g. Outstation, Local Church or Mass Centre." />
          </fieldset>
        </ActionForm>
        <ReadOnlyNote show={!editable} />
      </Card>
    </div>
  );
}
