import { headers } from "next/headers";
import type { Tx } from "@/lib/db";
import { hashToken, newToken } from "@/lib/auth/crypto";

/** How long an invitation link stays usable. */
export const INVITATION_DAYS = 7;

/**
 * Issue a one-time link for a login to set its password. Any open invitation for the login is
 * withdrawn first (one open invitation at a time). Only the token's hash is stored, so the link is
 * shown once, to the person issuing it, and can never be read back.
 */
export async function issueInvitation(tx: Tx, userId: string, by: string): Promise<{ token: string; expiresAt: Date }> {
  await tx`UPDATE user_invitations SET revoked_at = now(), revoked_by = ${by}
            WHERE user_id = ${userId} AND used_at IS NULL AND revoked_at IS NULL`;
  const token = newToken();
  const expiresAt = new Date(Date.now() + INVITATION_DAYS * 86400_000);
  await tx`INSERT INTO user_invitations (tenant_id, user_id, token_hash, created_by, expires_at)
           VALUES (app_tenant_id(), ${userId}, ${hashToken(token)}, ${by}, ${expiresAt})`;
  return { token, expiresAt };
}

/** The full address of an invitation link. APP_URL wins (set it in production); else this request's host. */
export async function invitationUrl(token: string): Promise<string> {
  const base = process.env.APP_URL?.replace(/\/+$/, "") ?? (await requestOrigin());
  return `${base}/invite/${token}`;
}

async function requestOrigin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  return `${proto}://${host}`;
}

/** A stored value that can never match a password: invited logins have no usable password until they set one. */
export const NO_PASSWORD = "!invited";
