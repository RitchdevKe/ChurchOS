"use server";

import { redirect } from "next/navigation";
import { withTenant } from "@/lib/db";
import { audit } from "@/lib/audit/log";
import { hashToken, newToken } from "./crypto";
import { recoveryMailConfigured, sendRecoveryMail } from "./recovery-mail";
import { readSession } from "./session";
import type { FormState } from "./actions";

export async function sendAuthenticatorLink(): Promise<FormState> {
  const session = await readSession();
  if (!session || session.mfa_verified_at) return { error: "Sign in again to request a recovery link." };
  if (!recoveryMailConfigured()) return { error: "Recovery email is currently unavailable." };
  const token = newToken();
  const scope = { tenantId: session.tenant_id, userId: session.user_id };
  const request = await withTenant(scope, async tx => {
    const [user] = await tx<{ email: string }[]>`
      UPDATE users SET mfa_recovery_sent_at = now() WHERE id = ${session.user_id}
        AND status = 'active' AND mfa_enrolled_at IS NOT NULL
        AND (mfa_recovery_sent_at IS NULL OR mfa_recovery_sent_at <= now() - interval '2 minutes')
      RETURNING email`;
    if (!user) return null;
    const hash = hashToken(token + ":" + user.email);
    const [active] = await tx`
      UPDATE sessions SET mfa_recovery_token_hash = ${hash}, mfa_recovery_expires_at = now() + interval '10 minutes'
       WHERE id = ${session.session_id} AND revoked_at IS NULL AND expires_at > now() AND mfa_verified_at IS NULL
       RETURNING id`;
    return active ? { email: user.email, hash } : null;
  });
  if (!request) return { error: "If you just requested a link, wait two minutes before trying again." };
  try {
    await sendRecoveryMail(request.email, token);
    return {};
  } catch {
    await withTenant(scope, tx => tx`
      UPDATE sessions SET mfa_recovery_token_hash = NULL, mfa_recovery_expires_at = NULL
       WHERE id = ${session.session_id} AND mfa_recovery_token_hash = ${request.hash}`);
    return { error: "The recovery email could not be sent. Try again in two minutes." };
  }
}

export async function confirmAuthenticatorLink(_: FormState, form: FormData): Promise<FormState> {
  const session = await readSession();
  if (!session || session.mfa_verified_at) return { error: "Open the link in the same browser where you requested it." };
  const token = String(form.get("token") ?? "");
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return { error: "The link is incomplete. Request a new email." };
  const reset = await withTenant({ tenantId: session.tenant_id, userId: session.user_id }, async tx => {
    const [user] = await tx<{ email: string }[]>`
      SELECT email FROM users WHERE id = ${session.user_id} AND status = 'active' AND mfa_enrolled_at IS NOT NULL FOR UPDATE`;
    if (!user) return false;
    const [consumed] = await tx`
      UPDATE sessions SET mfa_recovery_token_hash = NULL, mfa_recovery_expires_at = NULL
       WHERE id = ${session.session_id} AND revoked_at IS NULL AND mfa_verified_at IS NULL AND expires_at > now()
         AND mfa_recovery_expires_at > now() AND mfa_recovery_token_hash = ${hashToken(token + ":" + user.email)}
       RETURNING id`;
    if (!consumed) return false;
    await tx`UPDATE users SET mfa_secret_enc = NULL, mfa_enrolled_at = NULL, mfa_recovery_required = true WHERE id = ${session.user_id}`;
    await tx`UPDATE sessions SET revoked_at = now(), mfa_recovery_token_hash = NULL, mfa_recovery_expires_at = NULL
      WHERE user_id = ${session.user_id} AND id <> ${session.session_id} AND revoked_at IS NULL`;
    await audit(tx, { action: "auth.authenticator_recovery", entityType: "user", entityId: session.user_id, actorUserId: session.user_id });
    return true;
  });
  if (!reset) return { error: "This link is expired, already used, or belongs to a different sign-in. Request a new email." };
  redirect("/mfa/enrol");
}
