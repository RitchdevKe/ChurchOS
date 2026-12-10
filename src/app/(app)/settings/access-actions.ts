"use server";

import { z } from "zod";
import type { AppContext } from "@/lib/auth/session";
import type { Tx } from "@/lib/db";
import { settingsAction } from "@/lib/settings/run";
import { UserError } from "@/lib/actions-util";
import { audit } from "@/lib/audit/log";
import { PERMISSIONS } from "@/lib/rbac/catalogue";
import { needsMfa, parseMoneyToMinor, sodProblem } from "@/lib/settings/guards";
import { WIDGETS } from "@/lib/widgets";
import type { ActionResult } from "@/components/ActionForm";

const ADMIN = "settings.access.administer";
const KNOWN = new Set(PERMISSIONS.map((p) => p.code));
const uuid = z.uuid("Pick an item from the list.");

/** Roles the actor holds now, directly or through a delegation. */
async function heldRoleIds(tx: Tx, userId: string) {
  const rows = await tx<{ role_id: string }[]>`
    SELECT ra.role_id FROM role_assignments ra
     WHERE ra.user_id = ${userId} AND ra.valid_from <= now() AND (ra.valid_to IS NULL OR ra.valid_to > now())
    UNION
    SELECT ra.role_id FROM delegations d JOIN role_assignments ra ON ra.id = d.role_assignment_id
     WHERE d.delegate_user_id = ${userId} AND d.revoked_at IS NULL AND d.valid_from <= now() AND d.valid_to > now()`;
  return new Set(rows.map((r) => r.role_id));
}

/** Nobody may change the permissions of a role they hold (no self-escalation, no self-lockout). */
async function editableRole(tx: Tx, ctx: AppContext, roleId: string) {
  const [role] = await tx<{ id: string; name: string; requires_mfa: boolean }[]>`SELECT id, name, requires_mfa FROM roles WHERE id = ${roleId}`;
  if (!role) throw new UserError("A role with that id does not exist.");
  if ((await heldRoleIds(tx, ctx.user.id)).has(roleId)) {
    throw new UserError(`You hold "${role.name}", so another administrator must change its permissions.`);
  }
  return role;
}

/** After a change: refuse segregation-of-duties conflicts and switch MFA on when the role becomes privileged. */
async function enforceRoleRules(tx: Tx, roleId: string) {
  const codes = (await tx<{ permission_code: string }[]>`SELECT permission_code FROM role_permissions WHERE role_id = ${roleId}`)
    .map((r) => r.permission_code);
  const problem = sodProblem(codes);
  if (problem) throw new UserError(problem);
  if (needsMfa(codes)) await tx`UPDATE roles SET requires_mfa = true WHERE id = ${roleId} AND NOT requires_mfa`;
  return codes.length;
}

async function setPermissions(tx: Tx, ctx: AppContext, roleId: string, codes: string[], allow: boolean) {
  const role = await editableRole(tx, ctx, roleId);
  const valid = codes.filter((c) => KNOWN.has(c));
  if (valid.length === 0) throw new UserError("A permission from the catalogue is required.");
  if (allow) {
    for (const code of valid) {
      await tx`INSERT INTO role_permissions (tenant_id, role_id, permission_code) VALUES (app_tenant_id(), ${roleId}, ${code})
               ON CONFLICT DO NOTHING`;
    }
  } else {
    await tx`DELETE FROM role_permissions WHERE role_id = ${roleId} AND permission_code = ANY(${valid}::text[])`;
  }
  const total = await enforceRoleRules(tx, roleId);
  await audit(tx, { action: allow ? "settings.role.permission_grant" : "settings.role.permission_revoke", entityType: "roles",
    entityId: roleId, actorUserId: ctx.user.id, details: { role: role.name, permissions: valid, total_after: total } });
  return role;
}

export async function toggleRolePermission(roleId: string, code: string, allow: boolean): Promise<ActionResult> {
  return settingsAction(ADMIN, ["/settings/permissions", "/settings/roles"], async (ctx, tx) => {
    const role = await setPermissions(tx, ctx, roleId, [code], allow);
    return `${allow ? "Granted" : "Removed"} ${code} ${allow ? "to" : "from"} ${role.name}.`;
  });
}

export async function bulkRolePermissions(_: ActionResult, form: FormData): Promise<ActionResult> {
  const roleId = String(form.get("roleId") ?? "");
  const allow = form.get("value") === "allow";
  const codes = form.getAll("codes").map(String);
  return settingsAction(ADMIN, ["/settings/permissions", "/settings/roles"], async (ctx, tx) => {
    const role = await setPermissions(tx, ctx, roleId, codes, allow);
    return `${allow ? "Granted" : "Removed"} ${codes.length} permission${codes.length === 1 ? "" : "s"} ${allow ? "to" : "from"} ${role.name}.`;
  });
}

const NewRole = z.object({
  name: z.string().trim().min(3, "A role name needs at least 3 characters").max(80),
  description: z.string().trim().max(300).default(""),
  copyFrom: z.union([z.literal(""), z.uuid()]).default(""),
});

export async function createRole(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = NewRole.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  const code = v.name.toLowerCase().replace(/[^a-z]+/g, "_").replace(/^_|_$/g, "").slice(0, 60);
  if (code.length < 3) return { error: "A role name must contain letters." };
  return settingsAction(ADMIN, ["/settings/roles", "/settings/permissions"], async (ctx, tx) => {
    const [role] = await tx<{ id: string }[]>`
      INSERT INTO roles (tenant_id, code, name, description, requires_mfa, is_system)
      VALUES (app_tenant_id(), ${code}, ${v.name}, ${v.description}, false, false) RETURNING id`;
    if (v.copyFrom) {
      await tx`INSERT INTO role_permissions (tenant_id, role_id, permission_code)
               SELECT app_tenant_id(), ${role.id}, permission_code FROM role_permissions WHERE role_id = ${v.copyFrom}`;
      await enforceRoleRules(tx, role.id);
    }
    await audit(tx, { action: "settings.role.create", entityType: "roles", entityId: role.id, actorUserId: ctx.user.id,
      details: { code, name: v.name, copied_from: v.copyFrom || null } });
    return `Role "${v.name}" created. Set its permissions under Permissions, then assign it.`;
  });
}

const RoleDetails = z.object({
  roleId: uuid,
  name: z.string().trim().min(3).max(80),
  description: z.string().trim().max(300),
  requiresMfa: z.enum(["on", "off"]).default("off"),
});

export async function updateRoleDetails(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = RoleDetails.safeParse({ ...Object.fromEntries(form), requiresMfa: form.get("requiresMfa") ?? "off" });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  return settingsAction(ADMIN, ["/settings/roles", "/settings/permissions"], async (ctx, tx) => {
    const role = await editableRole(tx, ctx, v.roleId);
    const codes = (await tx<{ permission_code: string }[]>`SELECT permission_code FROM role_permissions WHERE role_id = ${v.roleId}`).map((r) => r.permission_code);
    const mfa = v.requiresMfa === "on" || needsMfa(codes);
    await tx`UPDATE roles SET name = ${v.name}, description = ${v.description}, requires_mfa = ${mfa} WHERE id = ${v.roleId}`;
    await audit(tx, { action: "settings.role.update", entityType: "roles", entityId: v.roleId, actorUserId: ctx.user.id,
      details: { before: { name: role.name, requires_mfa: role.requires_mfa }, after: { name: v.name, description: v.description, requires_mfa: mfa } } });
    return mfa && v.requiresMfa !== "on" ? "Saved. MFA stays on because this role holds privileged permissions." : "Role saved.";
  });
}

/** allowed=false records a denial for this person; allowed=true lifts it (closes it, keeps history). */
export async function toggleUserPermission(userId: string, code: string, allowed: boolean): Promise<ActionResult> {
  return settingsAction(ADMIN, "/settings/permissions", async (ctx, tx) => {
    if (!KNOWN.has(code)) throw new UserError("A permission from the catalogue is required.");
    if (userId === ctx.user.id) throw new UserError("You cannot change your own permissions.");
    const [u] = await tx<{ display_name: string }[]>`SELECT display_name FROM users WHERE id = ${userId}`;
    if (!u) throw new UserError("A user with that id does not exist.");
    if (allowed) {
      await tx`UPDATE user_permission_denials SET valid_to = now(), ended_by = ${ctx.user.id}
                WHERE user_id = ${userId} AND permission_code = ${code} AND valid_to IS NULL`;
    } else {
      await tx`INSERT INTO user_permission_denials (tenant_id, user_id, permission_code, reason, created_by)
               VALUES (app_tenant_id(), ${userId}, ${code}, 'Restricted in Settings > Permissions', ${ctx.user.id})
               ON CONFLICT (user_id, permission_code) WHERE valid_to IS NULL DO NOTHING`;
    }
    await audit(tx, { action: allowed ? "settings.user.denial_lift" : "settings.user.denial_add", entityType: "users",
      entityId: userId, actorUserId: ctx.user.id, details: { user: u.display_name, permission: code } });
    return allowed ? `${code} restored for ${u.display_name}.` : `${code} denied for ${u.display_name}.`;
  });
}

const Assignment = z.object({
  userId: uuid,
  roleId: uuid,
  scopeType: z.enum(["tenant", "org_unit", "financial_entity"]),
  orgUnitId: z.string().default(""),
  financialEntityId: z.string().default(""),
  includeDescendants: z.enum(["on", "off"]).default("off"),
  limit: z.string().default(""),
  validFrom: z.string().default(""),
  validTo: z.string().default(""),
  reason: z.string().trim().min(5, "A reason of at least 5 characters is required (e.g. the appointment decree)."),
});

export async function createAssignment(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = Assignment.safeParse({ ...Object.fromEntries(form), includeDescendants: form.get("includeDescendants") ?? "off" });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  return settingsAction(ADMIN, ["/settings/roles", "/settings/permissions"], async (ctx, tx) => {
    if (v.userId === ctx.user.id) throw new UserError("You cannot assign a role to yourself. Ask another administrator.");
    const unit = v.scopeType === "org_unit" ? v.orgUnitId : null;
    const fe = v.scopeType === "financial_entity" ? v.financialEntityId : null;
    if (v.scopeType === "org_unit" && !z.uuid().safeParse(unit).success) throw new UserError("A unit is required for a unit scope.");
    if (v.scopeType === "financial_entity" && !z.uuid().safeParse(fe).success) throw new UserError("A financial entity is required for that scope.");
    const limit = parseMoneyToMinor(v.limit);
    const from = v.validFrom ? new Date(`${v.validFrom}T00:00:00+03:00`) : new Date();
    const to = v.validTo ? new Date(`${v.validTo}T23:59:59+03:00`) : null;
    if (to && to <= from) throw new UserError("An end date must be after the start date.");
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO role_assignments (tenant_id, user_id, role_id, scope_type, scope_org_unit_id, scope_financial_entity_id,
                                    include_descendants, approval_limit_minor, valid_from, valid_to, reason, granted_by)
      VALUES (app_tenant_id(), ${v.userId}, ${v.roleId}, ${v.scopeType}, ${unit}, ${fe}, ${v.scopeType === "org_unit" && v.includeDescendants === "on"},
              ${limit === null ? null : limit.toString()}, ${from}, ${to}, ${v.reason}, ${ctx.user.id}) RETURNING id`;
    await audit(tx, { action: "settings.access.assign", entityType: "role_assignments", entityId: row.id, actorUserId: ctx.user.id,
      details: { user_id: v.userId, role_id: v.roleId, scope_type: v.scopeType, org_unit_id: unit, financial_entity_id: fe,
        approval_limit_minor: limit?.toString() ?? null, valid_from: from, valid_to: to, reason: v.reason } });
    return "Role assigned.";
  });
}

export async function endAssignment(assignmentId: string): Promise<ActionResult> {
  return settingsAction(ADMIN, ["/settings/roles", "/settings/permissions"], async (ctx, tx) => {
    const [a] = await tx<{ user_id: string; ended: boolean; scheduled: boolean }[]>`
      SELECT user_id, (valid_to <= now() OR valid_to = valid_from) IS TRUE AS ended,
             valid_from > now() AS scheduled
        FROM role_assignments WHERE id = ${assignmentId} FOR UPDATE`;
    if (!a) throw new UserError("An assignment with that id does not exist.");
    if (a.user_id === ctx.user.id) throw new UserError("You cannot end your own role assignment.");
    if (a.ended) throw new UserError("An assignment that has already ended cannot be ended again.");
    await tx`UPDATE role_assignments SET valid_to = greatest(now(), valid_from) WHERE id = ${assignmentId}`;
    // Delegations of this authority end with it.
    await tx`UPDATE delegations SET revoked_at = now() WHERE role_assignment_id = ${assignmentId} AND revoked_at IS NULL AND valid_to > now()`;
    await audit(tx, { action: a.scheduled ? "settings.access.cancel_assignment" : "settings.access.unassign", entityType: "role_assignments", entityId: assignmentId, actorUserId: ctx.user.id });
    return a.scheduled ? "Scheduled assignment cancelled." : "Assignment ended. History is kept.";
  });
}

const Delegation = z.object({
  assignmentId: uuid,
  delegateUserId: uuid,
  validFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A start date is required."),
  validTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "An end date is required."),
  reason: z.string().trim().min(5, "A reason of at least 5 characters is required."),
});

export async function createDelegation(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = Delegation.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  return settingsAction(ADMIN, ["/settings/roles", "/settings/permissions"], async (ctx, tx) => {
    if (v.delegateUserId === ctx.user.id) throw new UserError("You cannot delegate authority to yourself.");
    const [a] = await tx<{ user_id: string; valid_to: Date | null }[]>`
      SELECT user_id, valid_to FROM role_assignments WHERE id = ${v.assignmentId} AND valid_from <= now()`;
    if (!a || (a.valid_to && a.valid_to <= new Date())) throw new UserError("A delegation needs an assignment that is active now.");
    if (a.user_id === v.delegateUserId) throw new UserError("A person cannot delegate to themselves.");
    const from = new Date(`${v.validFrom}T00:00:00+03:00`);
    const to = new Date(`${v.validTo}T23:59:59+03:00`);
    if (to <= from) throw new UserError("An end date must be after the start date.");
    if (to.getTime() - from.getTime() > 180 * 86400_000) throw new UserError("A delegation can last at most 180 days.");
    if (a.valid_to && to > a.valid_to) throw new UserError("A delegation cannot outlast the assignment it delegates.");
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO delegations (tenant_id, delegator_user_id, delegate_user_id, role_assignment_id, valid_from, valid_to, reason, created_by)
      VALUES (app_tenant_id(), ${a.user_id}, ${v.delegateUserId}, ${v.assignmentId}, ${from}, ${to}, ${v.reason}, ${ctx.user.id}) RETURNING id`;
    await audit(tx, { action: "settings.access.delegate", entityType: "delegations", entityId: row.id, actorUserId: ctx.user.id,
      details: { assignment_id: v.assignmentId, delegator: a.user_id, delegate: v.delegateUserId, valid_from: from, valid_to: to, reason: v.reason } });
    return "Delegation recorded.";
  });
}

export async function revokeDelegation(delegationId: string): Promise<ActionResult> {
  return settingsAction(ADMIN, ["/settings/roles", "/settings/permissions"], async (ctx, tx) => {
    const r = await tx`UPDATE delegations SET revoked_at = now() WHERE id = ${delegationId} AND revoked_at IS NULL AND valid_to > now() RETURNING id`;
    if (r.length === 0) throw new UserError("A delegation that has ended or been revoked cannot be revoked again.");
    await audit(tx, { action: "settings.access.delegation_revoke", entityType: "delegations", entityId: delegationId, actorUserId: ctx.user.id });
    return "Delegation revoked.";
  });
}

const WIDGET_CODES = new Set(WIDGETS.map((w) => w.code));

async function setWidgets(tx: Tx, ctx: AppContext, roleId: string, codes: string[], visible: boolean) {
  const [role] = await tx<{ name: string }[]>`SELECT name FROM roles WHERE id = ${roleId}`;
  if (!role) throw new UserError("A role with that id does not exist.");
  const valid = codes.filter((c) => WIDGET_CODES.has(c));
  for (const code of valid) {
    await tx`INSERT INTO role_widgets (tenant_id, role_id, widget_code, visible, updated_by)
             VALUES (app_tenant_id(), ${roleId}, ${code}, ${visible}, ${ctx.user.id})
             ON CONFLICT (role_id, widget_code) DO UPDATE SET visible = EXCLUDED.visible, updated_at = now(), updated_by = EXCLUDED.updated_by`;
  }
  await audit(tx, { action: "settings.widgets.configure", entityType: "roles", entityId: roleId, actorUserId: ctx.user.id,
    details: { role: role.name, widgets: valid, visible } });
  return role.name;
}

export async function toggleRoleWidget(roleId: string, code: string, visible: boolean): Promise<ActionResult> {
  return settingsAction(ADMIN, ["/settings/widgets", "/dashboard"], async (ctx, tx) => {
    const name = await setWidgets(tx, ctx, roleId, [code], visible);
    return `${visible ? "Shown" : "Hidden"} for ${name}.`;
  });
}

export async function bulkRoleWidgets(_: ActionResult, form: FormData): Promise<ActionResult> {
  const roleId = String(form.get("roleId") ?? "");
  const visible = form.get("value") === "show";
  const codes = form.getAll("codes").map(String);
  return settingsAction(ADMIN, ["/settings/widgets", "/dashboard"], async (ctx, tx) => {
    const name = await setWidgets(tx, ctx, roleId, codes, visible);
    return `${codes.length} widget${codes.length === 1 ? "" : "s"} ${visible ? "shown" : "hidden"} for ${name}.`;
  });
}
