import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSql, withTenant } from "@/lib/db";
import { hashToken, newToken } from "@/lib/auth/crypto";
import { loadPrincipal, type Principal } from "@/lib/rbac/authz";

export const SESSION_COOKIE = "cos_session";

export type SessionRow = {
  session_id: string;
  tenant_id: string;
  user_id: string;
  expires_at: Date;
  mfa_verified_at: Date | null;
};

export async function requestMeta() {
  const h = await headers();
  return {
    ip: h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
    userAgent: h.get("user-agent")?.slice(0, 300) ?? null,
  };
}

export async function createSession(tenantId: string, userId: string, hours: number) {
  const token = newToken();
  const meta = await requestMeta();
  const expires = new Date(Date.now() + hours * 3600_000);
  await withTenant({ tenantId, userId }, (tx) => tx`
    INSERT INTO sessions (tenant_id, user_id, token_hash, expires_at, ip, user_agent)
    VALUES (${tenantId}, ${userId}, ${hashToken(token)}, ${expires}, ${meta.ip}, ${meta.userAgent})`);
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires,
  });
}

export const readSession = cache(async (): Promise<SessionRow | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const rows = await getSql()<SessionRow[]>`SELECT * FROM auth_find_session(${hashToken(token)})`;
  return rows[0] ?? null;
});

export async function revokeCurrentSession() {
  const s = await readSession();
  if (s) {
    await withTenant({ tenantId: s.tenant_id, userId: s.user_id }, (tx) =>
      tx`UPDATE sessions SET revoked_at = now() WHERE id = ${s.session_id}`);
  }
  (await cookies()).delete(SESSION_COOKIE);
}

export type AppContext = {
  session: SessionRow;
  principal: Principal;
  user: { id: string; displayName: string; email: string; mfaEnrolled: boolean; mfaRecoveryRequired: boolean };
  tenant: { id: string; name: string; shortCode: string; timezone: string; baseCurrency: string; labels: Record<string, string>; logoVersion: string | null };
};

/**
 * Load the signed-in context for a page. Redirects to sign-in when there is
 * no session, and to MFA when a privileged role has not verified MFA.
 */
export async function requireContext(opts: { allowPendingMfa?: boolean } = {}): Promise<AppContext> {
  const session = await readSession();
  if (!session) redirect("/login");
  const ctx = await loadContext(session);
  if (!opts.allowPendingMfa && (ctx.principal.requiresMfa || (ctx.principal.mfaEnabled && ctx.user.mfaRecoveryRequired)) && !session.mfa_verified_at) {
    redirect(ctx.user.mfaEnrolled ? "/mfa/verify" : "/mfa/enrol");
  }
  return ctx;
}

// Cached per request so layout, page and sections share one load.
const loadContext = cache(async (session: SessionRow): Promise<AppContext> => {
  return withTenant({ tenantId: session.tenant_id, userId: session.user_id }, async (tx) => {
    const principal = await loadPrincipal(tx, session.tenant_id, session.user_id);
    const [u] = await tx<{ id: string; display_name: string; email: string; mfa_enrolled_at: Date | null; mfa_recovery_required: boolean }[]>`
      SELECT id, display_name, email, mfa_enrolled_at, mfa_recovery_required FROM users WHERE id = ${session.user_id}`;
    const [t] = await tx<{ id: string; name: string; short_code: string; timezone: string; base_currency: string; labels: Record<string, string>; logo_version: string | null }[]>`
      SELECT t.id, coalesce(p.display_name, t.name) AS name, t.short_code, s.timezone, s.base_currency, s.labels,
             CASE WHEN p.logo_mime IS NOT NULL THEN extract(epoch FROM p.logo_updated_at)::bigint::text END AS logo_version
        FROM tenants t JOIN tenant_settings s ON s.tenant_id = t.id
        LEFT JOIN tenant_profiles p ON p.tenant_id = t.id`;
    return {
      session,
      principal,
      user: { id: u.id, displayName: u.display_name, email: u.email, mfaEnrolled: !!u.mfa_enrolled_at, mfaRecoveryRequired: u.mfa_recovery_required },
      tenant: { id: t.id, name: t.name, shortCode: t.short_code, timezone: t.timezone, baseCurrency: t.base_currency, labels: t.labels ?? {}, logoVersion: t.logo_version },
    };
  });
});
