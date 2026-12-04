import { KeyRound, MessageSquare, Smartphone, Landmark, Mail, Send, Satellite } from "lucide-react";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { INTEGRATIONS, STATUS_LABELS } from "@/lib/integrations";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, fmtDateTime, inputCls, labelCls } from "@/components/ui";
import { saveIntegration } from "../integration-actions";

type Row = {
  kind: string; status: string; environment: string; owner_user_id: string | null; owner: string | null; credential_ref: string | null;
  settings: Record<string, string>; retry_max: number; retry_backoff_seconds: number; last_success_at: Date | null;
  last_error: string | null; last_error_at: Date | null; updated_at: Date; updated_by_name: string | null;
};

const ICONS: Record<string, React.ReactNode> = {
  mpesa: <Smartphone className="h-5 w-5" />, bank_feed: <Landmark className="h-5 w-5" />, sms: <MessageSquare className="h-5 w-5" />,
  email: <Mail className="h-5 w-5" />, whatsapp: <Send className="h-5 w-5" />, vehicle_tracking: <Satellite className="h-5 w-5" />,
};

export default async function IntegrationsSection({ category }: { category: "payments" | "messaging" | "tracking" }) {
  const ctx = await requireContext();
  if (!can(ctx.principal, "settings.integration.view")) return <NoAccess />;
  const editable = can(ctx.principal, "settings.integration.configure");
  const { rows, users } = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => ({
    rows: await tx<Row[]>`
      SELECT i.kind, i.status, i.environment, i.owner_user_id, o.display_name AS owner, i.credential_ref, i.settings, i.retry_max,
             i.retry_backoff_seconds, i.last_success_at, i.last_error, i.last_error_at, i.updated_at, u.display_name AS updated_by_name
        FROM integrations i LEFT JOIN users o ON o.id = i.owner_user_id LEFT JOIN users u ON u.id = i.updated_by`,
    users: await tx<{ id: string; display_name: string }[]>`SELECT id, display_name FROM users WHERE status IN ('active','invited') ORDER BY display_name`,
  }));
  const byKind = Object.fromEntries(rows.map((r) => [r.kind, r]));

  return (
    <div className="space-y-5">
      <div role="note" className="flex items-start gap-3 rounded-2xl border-2 border-ocean/15 bg-white p-4 text-sm text-ink/80">
        <KeyRound className="mt-0.5 h-5 w-5 shrink-0 text-ocean" />
        <p>Passwords, API keys and M-Pesa passkeys are <strong>never stored in Church OS</strong>. Keep them in your secrets manager and enter only
          the reference (for example <code className="rounded bg-ice px-1 font-mono text-xs">vault://churchos/diocese/mpesa</code>). Live payment
          processing is built with Finance in Phase 2; until then connections can be prepared and reviewed here.</p>
      </div>

      {INTEGRATIONS.filter((d) => d.category === category).map((d) => {
        const r = byKind[d.kind];
        const status = r?.status ?? "not_configured";
        const tone = status === "active" ? "mint" : status === "error" ? "amber" : status === "not_configured" ? "grey" : "ocean";
        return (
          <Card key={d.kind}>
            <div className="mb-4 flex flex-wrap items-start gap-3">
              <span className="grid h-11 w-11 place-items-center rounded-xl bg-ocean text-mint">{ICONS[d.kind]}</span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-black text-ocean">{d.label}</h2>
                  <Badge tone={tone}>{STATUS_LABELS[status]}</Badge>
                  <Badge tone={r?.environment === "production" ? "amber" : "grey"}>{r?.environment ?? "sandbox"}</Badge>
                </div>
                <p className="text-sm text-ink/70">{d.description}</p>
              </div>
              <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs">
                <dt className="font-bold text-ocean/70">Owner</dt><dd>{r?.owner ?? "Not set"}</dd>
                <dt className="font-bold text-ocean/70">Last success</dt><dd>{r?.last_success_at ? fmtDateTime(r.last_success_at, ctx.tenant.timezone) : "Never"}</dd>
                <dt className="font-bold text-ocean/70">Last error</dt><dd className="max-w-[220px] truncate" title={r?.last_error ?? ""}>{r?.last_error ?? "None"}</dd>
              </dl>
            </div>

            <ActionForm action={saveIntegration} submitLabel={`Save ${d.label}`} resetOnSuccess={false} readOnly={!editable} className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
              <fieldset disabled={!editable} className="contents">
                <input type="hidden" name="kind" value={d.kind} />
                {d.fields.map((f) => f.type === "select" ? (
                  <div key={f.key}>
                    <label className={labelCls} htmlFor={`${d.kind}-${f.key}`}>{f.label}</label>
                    <select id={`${d.kind}-${f.key}`} name={`f_${f.key}`} defaultValue={r?.settings?.[f.key] ?? ""} className={inputCls}>
                      <option value="">Choose...</option>
                      {f.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </div>
                ) : (
                  <Field key={f.key} label={f.label} name={`f_${f.key}`} id={`${d.kind}-${f.key}`} type={f.type === "number" ? "text" : f.type}
                    inputMode={f.type === "number" ? "numeric" : undefined} defaultValue={r?.settings?.[f.key] ?? ""} placeholder={f.placeholder} hint={f.hint} />
                ))}
                <Field label="Credential reference" name="credentialRef" id={`${d.kind}-cred`} defaultValue={r?.credential_ref ?? ""}
                  placeholder="vault://..." className="md:col-span-2" hint={`Where the ${d.secretsHint.toLowerCase()} are kept.`} />
                <div>
                  <label className={labelCls} htmlFor={`${d.kind}-owner`}>Accountable owner</label>
                  <select id={`${d.kind}-owner`} name="ownerUserId" defaultValue={r?.owner_user_id ?? ""} className={inputCls}>
                    <option value="">Not set</option>
                    {users.map((u) => <option key={u.id} value={u.id}>{u.display_name}</option>)}
                  </select>
                </div>
                <div>
                  <label className={labelCls} htmlFor={`${d.kind}-env`}>Environment</label>
                  <select id={`${d.kind}-env`} name="environment" defaultValue={r?.environment ?? "sandbox"} className={inputCls}>
                    <option value="sandbox">Sandbox (testing)</option><option value="production">Production (live)</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls} htmlFor={`${d.kind}-status`}>Status</label>
                  <select id={`${d.kind}-status`} name="status" defaultValue={status === "error" ? "paused" : status} className={inputCls}>
                    <option value="not_configured">Not configured</option><option value="configured">Configured</option>
                    <option value="active">Active</option><option value="paused">Paused</option>
                  </select>
                </div>
                <Field label="Retries" name="retryMax" id={`${d.kind}-retry`} type="number" min={0} max={20} defaultValue={r?.retry_max ?? 5} />
                <Field label="Back-off (seconds)" name="retryBackoff" id={`${d.kind}-backoff`} type="number" min={5} max={86400} defaultValue={r?.retry_backoff_seconds ?? 60} />
              </fieldset>
            </ActionForm>
            {r && <p className="mt-3 text-xs text-ink/50">Last changed {fmtDateTime(r.updated_at, ctx.tenant.timezone)}{r.updated_by_name ? ` by ${r.updated_by_name}` : ""}</p>}
            {!editable && <p className="mt-3 text-xs font-semibold text-ink/60">You can view this connection but your role cannot change it.</p>}
          </Card>
        );
      })}
    </div>
  );
}
