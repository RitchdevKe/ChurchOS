"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext, type AppContext } from "@/lib/auth/session";
import { withTenant, type Tx } from "@/lib/db";
import { assertCan, ForbiddenError, scopeFor } from "@/lib/rbac/authz";
import { audit } from "@/lib/audit/log";
import { toResult, UserError } from "@/lib/actions-util";
import { INVITATION_DAYS, NO_PASSWORD, invitationUrl, issueInvitation } from "@/lib/auth/invitations";
import type { ActionResult } from "@/components/ActionForm";

const PATHS = ["/registration/people", "/registration/registry"];
const PERM = "registration.user.create";

/** Signed-in, one tenant transaction, friendly errors, refresh. `fn` returns the result to show. */
async function run(fn: (ctx: AppContext, tx: Tx) => Promise<ActionResult>): Promise<ActionResult> {
  try {
    const ctx = await requireContext();
    const out = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, (tx) => fn(ctx, tx));
    for (const p of PATHS) revalidatePath(p);
    return out;
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (/users_email_unique/.test(msg)) return { error: "That email address already has a login (possibly in another diocese). Use a different address." };
    return toResult(e);
  }
}

/** The unit whose authority covers a login: its person's home unit, else the Diocese (tenant-wide). */
async function loginUnit(tx: Tx, userId: string) {
  const [u] = await tx<{ id: string; email: string; display_name: string; status: string; unit: string | null }[]>`
    SELECT u.id, u.email, u.display_name, u.status, pe.home_org_unit_id AS unit
      FROM users u LEFT JOIN persons pe ON pe.id = u.person_id WHERE u.id = ${userId}`;
  if (!u) throw new UserError("That login does not exist.");
  return u;
}

/** Authority over the login's unit; a login with no person (no unit) needs diocese-wide authority. */
function canOn(ctx: AppContext, unit: string | null) {
  if (unit) return assertCan(ctx.principal, PERM, { orgUnitId: unit });
  if (scopeFor(ctx.principal, PERM) !== "all") throw new ForbiddenError(PERM);
}

const Invite = z.object({
  personId: z.string().uuid("Choose the person who will use this login."),
  email: z.string().trim().toLowerCase().regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, "Enter a valid email address."),
  displayName: z.string().trim().max(120).default(""),
});

/**
 * Create a login for a registered person and issue a one-time link for them to set their own password.
 * Nobody, the inviter included, ever knows the password. Roles are given in Settings > Roles & access.
 */
export async function inviteUser(_: ActionResult, form: FormData): Promise<ActionResult> {
  const r = Invite.safeParse(Object.fromEntries(form));
  if (!r.success) return { error: r.error.issues[0]?.message ?? "Check the form." };
  const v = r.data;
  return run(async (ctx, tx) => {
    const [pe] = await tx<{ full_name: string; title: string | null; status: string; unit: string | null }[]>`
      SELECT full_name, title, status, home_org_unit_id AS unit FROM persons WHERE id = ${v.personId}`;
    if (!pe) throw new UserError("That person is not registered.");
    canOn(ctx, pe.unit);
    if (pe.status !== "active") throw new UserError(`${pe.full_name} is not active, so cannot be given a login.`);
    const [has] = await tx<{ email: string }[]>`SELECT email FROM users WHERE person_id = ${v.personId}`;
    if (has) throw new UserError(`${pe.full_name} already has a login (${has.email}).`);
    const name = v.displayName || [pe.title, pe.full_name].filter(Boolean).join(" ");
    const [u] = await tx<{ id: string }[]>`
      INSERT INTO users (tenant_id, person_id, email, display_name, password_hash, status, created_by)
      VALUES (app_tenant_id(), ${v.personId}, ${v.email}, ${name}, ${NO_PASSWORD}, 'invited', ${ctx.user.id}) RETURNING id`;
    const [reg] = await tx<{ id: string }[]>`SELECT register_record('user', app_tenant_id(), ${u.id}, ${ctx.user.id}) AS id`;
    const [n] = await tx<{ number: string }[]>`SELECT number FROM registrations WHERE id = ${reg.id}`;
    const { token } = await issueInvitation(tx, u.id, ctx.user.id);
    await audit(tx, { action: "registration.user.invite", entityType: "user", entityId: u.id, actorUserId: ctx.user.id,
      details: { number: n.number, person_id: v.personId, email: v.email } });
    return {
      ok: `Login ${n.number} created for ${name}. Send them this link (it works once, for ${INVITATION_DAYS} days). It is shown only now. Then give the login its roles in Settings > Roles & access.`,
      link: await invitationUrl(token),
    };
  });
}

/** A fresh link for a login that has not set its password yet. The old link stops working. */
export async function reissueInvitation(userId: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return run(async (ctx, tx) => {
    const u = await loginUnit(tx, userId);
    canOn(ctx, u.unit);
    if (u.status !== "invited") throw new UserError(`${u.display_name} has already set a password.`);
    const { token } = await issueInvitation(tx, userId, ctx.user.id);
    await audit(tx, { action: "registration.user.reinvite", entityType: "user", entityId: userId, actorUserId: ctx.user.id, details: { email: u.email } });
    return { ok: `New link for ${u.display_name} (the old one no longer works). Shown only now.`, link: await invitationUrl(token) };
  });
}

/** Withdraw an unused link, for example one sent to the wrong address. */
export async function withdrawInvitation(userId: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return run(async (ctx, tx) => {
    const u = await loginUnit(tx, userId);
    canOn(ctx, u.unit);
    const done = await tx`UPDATE user_invitations SET revoked_at = now(), revoked_by = ${ctx.user.id}
                          WHERE user_id = ${userId} AND used_at IS NULL AND revoked_at IS NULL RETURNING id`;
    if (done.length === 0) throw new UserError("There is no open link to withdraw.");
    await audit(tx, { action: "registration.user.withdraw_invitation", entityType: "user", entityId: userId, actorUserId: ctx.user.id, details: { email: u.email } });
    return { ok: `Link for ${u.display_name} withdrawn.` };
  });
}

const Reason = z.object({ reason: z.string().trim().min(5, "Give a reason (at least 5 characters).").max(300) });

/** Stop a login from signing in (signed-in sessions end at once). History and records stay. */
export async function suspendUser(userId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const r = Reason.safeParse(Object.fromEntries(form));
  if (!r.success) return { error: r.error.issues[0]?.message };
  return run(async (ctx, tx) => {
    const u = await loginUnit(tx, userId);
    canOn(ctx, u.unit);
    if (userId === ctx.user.id) throw new UserError("You cannot suspend your own login.");
    if (u.status !== "active") throw new UserError(`${u.display_name} is not active.`);
    const [last] = await tx<{ last: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM role_assignments ra JOIN roles r ON r.id = ra.role_id
                      WHERE ra.user_id = ${userId} AND r.code = 'super_administrator' AND (ra.valid_to IS NULL OR ra.valid_to > now()))
         AND NOT EXISTS (SELECT 1 FROM role_assignments ra JOIN roles r ON r.id = ra.role_id JOIN users o ON o.id = ra.user_id
                      WHERE ra.user_id <> ${userId} AND o.status = 'active' AND r.code = 'super_administrator'
                        AND (ra.valid_to IS NULL OR ra.valid_to > now())) AS last`;
    if (last.last) throw new UserError(`${u.display_name} is the only active Super Administrator; give the role to someone else first.`);
    await tx`UPDATE users SET status = 'suspended' WHERE id = ${userId}`;
    await tx`UPDATE sessions SET revoked_at = now() WHERE user_id = ${userId} AND revoked_at IS NULL`;
    await audit(tx, { action: "registration.user.suspend", entityType: "user", entityId: userId, actorUserId: ctx.user.id, details: { reason: r.data.reason } });
    return { ok: `${u.display_name} can no longer sign in.` };
  });
}

export async function reactivateUser(userId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const r = Reason.safeParse(Object.fromEntries(form));
  if (!r.success) return { error: r.error.issues[0]?.message };
  return run(async (ctx, tx) => {
    const u = await loginUnit(tx, userId);
    canOn(ctx, u.unit);
    if (u.status !== "suspended") throw new UserError(`${u.display_name} is not suspended.`);
    await tx`UPDATE users SET status = 'active' WHERE id = ${userId}`;
    await audit(tx, { action: "registration.user.reactivate", entityType: "user", entityId: userId, actorUserId: ctx.user.id, details: { reason: r.data.reason } });
    return { ok: `${u.display_name} can sign in again.` };
  });
}
