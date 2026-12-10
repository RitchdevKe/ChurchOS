"use server";

import { z } from "zod";
import { settingsAction } from "@/lib/settings/run";
import { UserError } from "@/lib/actions-util";
import { audit } from "@/lib/audit/log";
import { INTEGRATIONS, TRACKING_CREDENTIAL_REF } from "@/lib/integrations";
import type { ActionResult } from "@/components/ActionForm";

const Base = z.object({
  kind: z.enum(["mpesa", "bank_feed", "sms", "email", "whatsapp", "vehicle_tracking"]),
  status: z.enum(["not_configured", "configured", "active", "paused"]),
  environment: z.enum(["sandbox", "production"]),
  ownerUserId: z.string().default(""),
  credentialRef: z.string().trim().default(""),
  retryMax: z.coerce.number().int().min(0, "Retries must be 0 to 20").max(20, "Retries must be 0 to 20"),
  retryBackoff: z.coerce.number().int().min(5, "Back-off must be 5 seconds to 1 day").max(86400, "Back-off must be 5 seconds to 1 day"),
});

/** Anything that looks like a secret is refused outright: it belongs in the secrets manager. */
const SECRETISH = /^(sk|pk|xox|ghp|AKIA)[-_A-Za-z0-9]{8,}|[A-Za-z0-9+/]{40,}={0,2}$/;

export async function saveIntegration(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = Base.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  const def = INTEGRATIONS.find((d) => d.kind === v.kind)!;
  if (v.credentialRef && !/^(vault|secret|env):\/\/[A-Za-z0-9/_.\-]+$/.test(v.credentialRef)) {
    return { error: "A credential reference is a path like vault://churchos/diocese/mpesa, never the secret itself." };
  }
  const settings: Record<string, string> = {};
  for (const f of def.fields) {
    const val = String(form.get(`f_${f.key}`) ?? "").trim();
    if (!val) continue;
    if (val.length > 300) return { error: `${f.label} is too long.` };
    if (SECRETISH.test(val)) return { error: `${f.label} looks like a secret key. Store secrets in the secrets manager and enter only the reference.` };
    if (f.type === "email" && !z.email().safeParse(val).success) return { error: `${f.label} must be a valid email address.` };
    if (f.type === "url" && !/^https:\/\/\S+$/.test(val)) return { error: `${f.label} must start with https://` };
    if (f.type === "number" && !/^\d{1,6}$/.test(val)) return { error: `${f.label} must be a whole number.` };
    if (f.type === "select" && !f.options!.some((o) => o.value === val)) return { error: `Choose a valid ${f.label.toLowerCase()}.` };
    if (f.pattern && !new RegExp(f.pattern).test(val)) return { error: `${f.label} is not in the expected format.` };
    settings[f.key] = val;
  }
  const owner = z.uuid().safeParse(v.ownerUserId).success ? v.ownerUserId : null;
  if ((v.status === "active" || v.status === "configured") && (!v.credentialRef || !owner)) {
    return { error: "An integration needs a credential reference and an accountable owner before it can be configured or active." };
  }
  if (v.kind === "vehicle_tracking" && (v.status === "active" || v.status === "configured")
    && !TRACKING_CREDENTIAL_REF.test(v.credentialRef)) {
    return { error: "Vehicle tracking requires an environment variable reference such as env://VEHICLE_TRACKING_KEY." };
  }
  return settingsAction("settings.integration.configure", "/settings/integrations", async (ctx, tx) => {
    const [before] = await tx`SELECT status, environment, owner_user_id, credential_ref, settings, retry_max, retry_backoff_seconds
                                FROM integrations WHERE kind = ${v.kind}`;
    const wasReadyInProduction = before?.environment === "production" && ["configured", "active", "paused"].includes(before.status);
    if (v.environment === "production" && v.status === "active" && !wasReadyInProduction) {
      // Going live in production is a deliberate two-step: configure it first, then activate.
      throw new UserError("A new production connection must first be saved as Configured, then activated in a second step.");
    }
    const [saved] = await tx<{ id: string }[]>`
      INSERT INTO integrations (tenant_id, kind, status, environment, owner_user_id, credential_ref, settings, retry_max, retry_backoff_seconds, updated_by)
      VALUES (app_tenant_id(), ${v.kind}, ${v.status}, ${v.environment}, ${owner}, ${v.credentialRef || null}, ${tx.json(settings)},
              ${v.retryMax}, ${v.retryBackoff}, ${ctx.user.id})
      ON CONFLICT (tenant_id, kind) DO UPDATE SET status = EXCLUDED.status, environment = EXCLUDED.environment,
        owner_user_id = EXCLUDED.owner_user_id, credential_ref = EXCLUDED.credential_ref, settings = EXCLUDED.settings,
        retry_max = EXCLUDED.retry_max, retry_backoff_seconds = EXCLUDED.retry_backoff_seconds, updated_at = now(), updated_by = EXCLUDED.updated_by
      RETURNING id`;
    await audit(tx, { action: "settings.integration.configure", entityType: "integrations", entityId: saved.id, actorUserId: ctx.user.id,
      details: { kind: v.kind, before: before ?? null, after: { status: v.status, environment: v.environment, owner_user_id: owner, credential_ref: v.credentialRef || null, settings } } });
    return `${def.label} saved.`;
  });
}
