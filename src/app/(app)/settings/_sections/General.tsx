import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { ActionForm } from "@/components/ActionForm";
import { Card, NoAccess, SectionIntro, inputCls, labelCls } from "@/components/ui";
import { updateGeneralSettings } from "../actions";

const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];

export default async function GeneralSettingsSection() {
  const ctx = await requireContext();
  if (!can(ctx.principal, "settings.general.view")) return <NoAccess />;
  const editable = can(ctx.principal, "settings.general.configure");
  const [s] = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) =>
    tx<{ timezone: string; base_currency: string; fy_start_month: number; session_hours: number; labels: Record<string, string>; mfa_required_for_privileged: boolean }[]>`
      SELECT timezone, base_currency, fy_start_month, session_hours, labels, mfa_required_for_privileged FROM tenant_settings`);
  return (
    <>
      <SectionIntro text="Diocese identity, locale and terminology. Every change is recorded in the audit trail with before and after values." />
      <Card className="max-w-2xl">
        <ActionForm action={updateGeneralSettings} submitLabel="Save settings" className="grid gap-4 sm:grid-cols-2">
          <fieldset disabled={!editable} className="contents">
            <div><label className={labelCls} htmlFor="timezone">Timezone</label><input id="timezone" name="timezone" defaultValue={s.timezone} className={inputCls} /></div>
            <div><label className={labelCls} htmlFor="baseCurrency">Base currency</label><input id="baseCurrency" name="baseCurrency" defaultValue={s.base_currency} className={inputCls} /></div>
            <div><label className={labelCls} htmlFor="fyStartMonth">Financial year starts</label>
              <select id="fyStartMonth" name="fyStartMonth" defaultValue={s.fy_start_month} className={inputCls}>
                {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
              </select></div>
            <div><label className={labelCls} htmlFor="sessionHours">Session length (hours)</label><input id="sessionHours" name="sessionHours" type="number" min={1} max={24} defaultValue={s.session_hours} className={inputCls} /></div>
            <div className="sm:col-span-2"><label className={labelCls} htmlFor="outstationLabel">Name used for outstations</label>
              <input id="outstationLabel" name="outstationLabel" defaultValue={s.labels?.outstation ?? "Outstation"} className={inputCls} />
              <p className="mt-1 text-xs text-ink/60">E.g. Outstation, Local Church or Mass Centre.</p></div>
            <p className="text-xs text-ink/60 sm:col-span-2">MFA for finance, HR and admin roles: <strong>{s.mfa_required_for_privileged ? "required" : "off"}</strong></p>
          </fieldset>
        </ActionForm>
        {!editable && <p className="mt-3 text-xs text-ink/60">You can view these settings but not change them.</p>}
      </Card>
    </>
  );
}
