"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { getSql, withTenant } from "@/lib/db";
import { hashPassword, passwordProblems, verifyPassword } from "@/lib/auth/password";
import { createSession, readSession, requestMeta, revokeCurrentSession } from "@/lib/auth/session";
import { decryptSecret, encryptSecret, hashToken } from "@/lib/auth/crypto";
import { newTotpSecret, verifyTotp } from "@/lib/auth/mfa";
import { audit } from "@/lib/audit/log";
import { loadPrincipal } from "@/lib/rbac/authz";

export type FormState = { error?: string } | undefined;

const SignIn = z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(1) });

export async function signInAction(_: FormState, form: FormData): Promise<FormState> {
  const parsed = SignIn.safeParse({ email: form.get("email"), password: form.get("password") });
  if (!parsed.success) return { error: "Enter your email and password." };
  const { email, password } = parsed.data;
  const meta = await requestMeta();

  const [u] = await getSql()<{ user_id: string; tenant_id: string; password_hash: string; status: string; tenant_status: string }[]>`
    SELECT * FROM auth_find_user_by_email(${email})`;
  const ok = await verifyPassword(u?.password_hash, password);

  if (!u || !ok || u.status !== "active" || u.tenant_status !== "active") {
    if (u) {
      await withTenant({ tenantId: u.tenant_id }, (tx) => audit(tx, {
        action: "auth.sign_in", entityType: "user", entityId: u.user_id, outcome: "failure",
        actorUserId: u.user_id, details: { reason: !ok ? "bad_password" : "inactive" }, ...meta,
      }));
    }
    return { error: "Email or password is incorrect, or the account is not active." };
  }

  const { hours, next } = await withTenant({ tenantId: u.tenant_id, userId: u.user_id }, async (tx) => {
    await tx`UPDATE users SET last_sign_in_at = now() WHERE id = ${u.user_id}`;
    await audit(tx, { action: "auth.sign_in", entityType: "user", entityId: u.user_id, actorUserId: u.user_id, ...meta });
    const [s] = await tx<{ session_hours: number }[]>`SELECT session_hours FROM tenant_settings`;
    // Go straight to the MFA step when the user's roles need it (one redirect, not two).
    const principal = await loadPrincipal(tx, u.tenant_id, u.user_id);
    const [m] = await tx<{ enrolled: boolean; mfa_recovery_required: boolean }[]>`SELECT mfa_enrolled_at IS NOT NULL AS enrolled, mfa_recovery_required FROM users WHERE id = ${u.user_id}`;
    const next = principal.mfaEnabled && m.mfa_recovery_required ? "/mfa/enrol" : !principal.requiresMfa ? "/dashboard" : m.enrolled ? "/mfa/verify" : "/mfa/enrol";
    return { hours: s?.session_hours ?? 8, next };
  });
  await createSession(u.tenant_id, u.user_id, hours);
  redirect(next);
}

export async function signOutAction() {
  const s = await readSession();
  if (s) {
    await withTenant({ tenantId: s.tenant_id, userId: s.user_id }, (tx) =>
      audit(tx, { action: "auth.sign_out", entityType: "user", entityId: s.user_id, actorUserId: s.user_id }));
  }
  await revokeCurrentSession();
  redirect("/login");
}

/** Start enrolment: store a new encrypted secret (not active until confirmed). */
export async function beginMfaEnrolment(): Promise<string> {
  const s = await readSession();
  if (!s) redirect("/login");
  return withTenant({ tenantId: s.tenant_id, userId: s.user_id }, async (tx) => {
    const [u] = await tx<{ mfa_enrolled_at: Date | null; mfa_secret_enc: string | null }[]>`
      SELECT mfa_enrolled_at, mfa_secret_enc FROM users WHERE id = ${s.user_id} FOR UPDATE`;
    const [session] = await tx`SELECT id FROM sessions WHERE id = ${s.session_id} AND revoked_at IS NULL AND expires_at > now()`;
    if (!session) redirect("/login");
    if (u.mfa_enrolled_at) redirect("/mfa/verify");
    if (u.mfa_secret_enc) return decryptSecret(u.mfa_secret_enc);
    const secret = newTotpSecret();
    await tx`UPDATE users SET mfa_secret_enc = ${encryptSecret(secret)} WHERE id = ${s.user_id}`;
    return secret;
  });
}

async function checkCode(form: FormData, enrolling: boolean): Promise<FormState> {
  const s = await readSession();
  if (!s) redirect("/login");
  const code = String(form.get("code") ?? "");
  const meta = await requestMeta();
  const ok = await withTenant({ tenantId: s.tenant_id, userId: s.user_id }, async (tx) => {
    const [u] = await tx<{ mfa_secret_enc: string | null; mfa_enrolled_at: Date | null }[]>`
      SELECT mfa_secret_enc, mfa_enrolled_at FROM users WHERE id = ${s.user_id} FOR UPDATE`;
    const [session] = await tx`SELECT id FROM sessions WHERE id = ${s.session_id} AND revoked_at IS NULL AND expires_at > now()`;
    if (!session || !u.mfa_secret_enc || enrolling === Boolean(u.mfa_enrolled_at)) return false;
    const valid = verifyTotp(decryptSecret(u.mfa_secret_enc), code);
    await audit(tx, {
      action: enrolling ? "auth.mfa_enrol" : "auth.mfa_verify", entityType: "user", entityId: s.user_id,
      actorUserId: s.user_id, outcome: valid ? "success" : "failure", ...meta,
    });
    if (valid) {
      if (enrolling) await tx`UPDATE users SET mfa_enrolled_at = now(), mfa_recovery_required = false WHERE id = ${s.user_id}`;
      await tx`UPDATE sessions SET mfa_verified_at = now() WHERE id = ${s.session_id}`;
    }
    return valid;
  });
  if (!ok) return { error: "That code is not valid. Check your authenticator app and try again." };
  redirect("/dashboard");
}

export async function confirmMfaEnrolment(_: FormState, form: FormData) {
  return checkCode(form, true);
}

export async function verifyMfa(_: FormState, form: FormData) {
  return checkCode(form, false);
}

/**
 * Set a password from a one-time invitation link. The token is the only proof of identity, so the
 * link is spent at once, and the login becomes active. MFA, where the login's roles need it, is set
 * up at the first sign-in.
 */
export async function acceptInvitation(token: string, _: FormState, form: FormData): Promise<FormState> {
  const password = String(form.get("password") ?? "");
  if (password !== String(form.get("confirm") ?? "")) return { error: "The two passwords do not match." };
  const problem = passwordProblems(password);
  if (problem) return { error: problem };
  const [inv] = await getSql()<{ invitation_id: string; tenant_id: string; user_id: string; email: string }[]>`
    SELECT * FROM auth_find_invitation(${hashToken(token)})`;
  if (!inv) return { error: "This link has expired or has already been used. Ask your administrator for a new one." };
  if (password.toLowerCase().includes(inv.email.split("@")[0].toLowerCase())) return { error: "Do not use your email name in your password." };
  const meta = await requestMeta();
  const hash = await hashPassword(password);
  await withTenant({ tenantId: inv.tenant_id, userId: inv.user_id }, async (tx) => {
    const done = await tx`UPDATE users SET password_hash = ${hash}, status = 'active' WHERE id = ${inv.user_id} AND status = 'invited' RETURNING id`;
    if (done.length === 0) throw new Error("This login is no longer waiting for a password.");
    await tx`UPDATE user_invitations SET used_at = now() WHERE id = ${inv.invitation_id}`;
    await audit(tx, { action: "auth.invitation_accept", entityType: "user", entityId: inv.user_id, actorUserId: inv.user_id, ...meta });
  });
  redirect("/login?welcome=1");
}
