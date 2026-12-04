"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { assertCan } from "@/lib/rbac/authz";
import { audit } from "@/lib/audit/log";
import { toResult } from "@/lib/actions-util";
import type { ActionResult } from "@/components/ActionForm";

const General = z.object({
  timezone: z.string().refine((tz) => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; } }, "Unknown timezone"),
  baseCurrency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Currency must be a 3-letter ISO code"),
  fyStartMonth: z.coerce.number().int().min(1).max(12),
  sessionHours: z.coerce.number().int().min(1).max(24),
  outstationLabel: z.string().trim().min(2).max(40),
});

export async function updateGeneralSettings(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = General.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  try {
    const ctx = await requireContext();
    assertCan(ctx.principal, "settings.general.configure");
    await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
      const [before] = await tx`SELECT timezone, base_currency, fy_start_month, session_hours, labels FROM tenant_settings`;
      const labels = { ...(before.labels ?? {}), outstation: v.outstationLabel, outstation_plural: v.outstationLabel + "s" };
      await tx`UPDATE tenant_settings SET timezone = ${v.timezone}, base_currency = ${v.baseCurrency},
                 fy_start_month = ${v.fyStartMonth}, session_hours = ${v.sessionHours},
                 labels = ${tx.json(labels)}, updated_at = now(), updated_by = ${ctx.user.id}`;
      await audit(tx, { action: "settings.general.configure", entityType: "tenant_settings", entityId: ctx.tenant.id,
        actorUserId: ctx.user.id, details: { before, after: { ...v, labels } } });
    });
    revalidatePath("/", "layout");
    return { ok: "Settings saved." };
  } catch (e) {
    return toResult(e);
  }
}
