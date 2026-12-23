import type { Tx } from "@/lib/db";

/**
 * Authorisation = role permission + scope (+ approval limit, + delegation).
 * Diocesan READ visibility never implies edit/approve: each action is its own
 * permission, and a grant only covers the scope it was assigned for.
 */

export type Grant = {
  permission: string;
  scopeType: "tenant" | "org_unit" | "financial_entity";
  scopeOrgUnitId: string | null;
  scopeFinancialEntityId: string | null;
  includeDescendants: boolean;
  approvalLimitMinor: string | null;
  viaDelegationId: string | null;
  /** Org units covered today (scope unit + descendants when allowed). */
  coveredOrgUnits: Set<string>;
};

export type Principal = {
  userId: string;
  tenantId: string;
  grants: Grant[];
  requiresMfa: boolean;
  /** Two-step verification is switched on for the diocese (Settings > Roles > Security). */
  mfaEnabled: boolean;
};

export type Target = { orgUnitId?: string | null; financialEntityId?: string | null };

type GrantRow = {
  permission_code: string;
  scope_type: Grant["scopeType"];
  scope_org_unit_id: string | null;
  scope_financial_entity_id: string | null;
  include_descendants: boolean;
  approval_limit_minor: string | null;
  requires_mfa: boolean;
  delegation_id: string | null;
};

export async function loadPrincipal(tx: Tx, tenantId: string, userId: string): Promise<Principal> {
  const rows = await tx<GrantRow[]>`
    SELECT rp.permission_code, ra.scope_type, ra.scope_org_unit_id, ra.scope_financial_entity_id,
           ra.include_descendants, ra.approval_limit_minor::text AS approval_limit_minor,
           r.requires_mfa, NULL::uuid AS delegation_id
      FROM role_assignments ra
      JOIN roles r ON r.id = ra.role_id
      JOIN role_permissions rp ON rp.role_id = r.id
     WHERE ra.user_id = ${userId}
       AND ra.valid_from <= now() AND (ra.valid_to IS NULL OR ra.valid_to > now())
       AND NOT EXISTS (SELECT 1 FROM user_permission_denials x
                        WHERE x.user_id = ${userId} AND x.permission_code = rp.permission_code
                          AND x.valid_from <= now() AND (x.valid_to IS NULL OR x.valid_to > now()))
    UNION ALL
    SELECT rp.permission_code, ra.scope_type, ra.scope_org_unit_id, ra.scope_financial_entity_id,
           ra.include_descendants, ra.approval_limit_minor::text,
           r.requires_mfa, d.id
      FROM delegations d
      JOIN role_assignments ra ON ra.id = d.role_assignment_id
      JOIN roles r ON r.id = ra.role_id
      JOIN role_permissions rp ON rp.role_id = r.id
     WHERE d.delegate_user_id = ${userId}
       AND d.revoked_at IS NULL AND d.valid_from <= now() AND d.valid_to > now()
       AND ra.valid_from <= now() AND (ra.valid_to IS NULL OR ra.valid_to > now())
       AND NOT EXISTS (SELECT 1 FROM user_permission_denials x
                        WHERE x.user_id = ${userId} AND x.permission_code = rp.permission_code
                          AND x.valid_from <= now() AND (x.valid_to IS NULL OR x.valid_to > now()))`;

  // Resolve covered org units once per distinct scope.
  const coverage = new Map<string, Set<string>>();
  for (const r of rows) {
    if (r.scope_type !== "org_unit" || !r.scope_org_unit_id) continue;
    const k = `${r.scope_org_unit_id}:${r.include_descendants}`;
    if (coverage.has(k)) continue;
    if (r.include_descendants) {
      const d = await tx<{ org_unit_id: string }[]>`
        SELECT org_unit_id FROM org_unit_descendants(${r.scope_org_unit_id})`;
      coverage.set(k, new Set(d.map((x) => x.org_unit_id)));
    } else {
      coverage.set(k, new Set([r.scope_org_unit_id]));
    }
  }

  const [settings] = await tx<{ mfa_required_for_privileged: boolean }[]>`
    SELECT mfa_required_for_privileged FROM tenant_settings`;

  return {
    userId,
    tenantId,
    mfaEnabled: settings?.mfa_required_for_privileged ?? true,
    requiresMfa: (settings?.mfa_required_for_privileged ?? true) && rows.some((r) => r.requires_mfa),
    grants: rows.map((r) => ({
      permission: r.permission_code,
      scopeType: r.scope_type,
      scopeOrgUnitId: r.scope_org_unit_id,
      scopeFinancialEntityId: r.scope_financial_entity_id,
      includeDescendants: r.include_descendants,
      approvalLimitMinor: r.approval_limit_minor,
      viaDelegationId: r.delegation_id,
      coveredOrgUnits:
        r.scope_type === "org_unit" && r.scope_org_unit_id
          ? coverage.get(`${r.scope_org_unit_id}:${r.include_descendants}`)!
          : new Set<string>(),
    })),
  };
}

function grantCovers(g: Grant, target?: Target): boolean {
  if (!target) return true; // "has this permission somewhere"
  if (g.scopeType === "tenant") return true;
  if (g.scopeType === "org_unit") return !!target.orgUnitId && g.coveredOrgUnits.has(target.orgUnitId);
  return !!target.financialEntityId && g.scopeFinancialEntityId === target.financialEntityId;
}

export function can(p: Principal, permission: string, target?: Target): boolean {
  return p.grants.some((g) => g.permission === permission && grantCovers(g, target));
}

/** Which org units can the principal use this permission on? */
export function scopeFor(p: Principal, permission: string): "all" | Set<string> {
  const out = new Set<string>();
  for (const g of p.grants) {
    if (g.permission !== permission) continue;
    if (g.scopeType === "tenant") return "all";
    for (const id of g.coveredOrgUnits) out.add(id);
  }
  return out;
}

export function canAccessModule(p: Principal, module: string): boolean {
  return p.grants.some((g) => g.permission.startsWith(module + "."));
}

export class ForbiddenError extends Error {
  constructor(public permission: string) {
    super(`Not authorised: ${permission}`);
  }
}

export function assertCan(p: Principal, permission: string, target?: Target) {
  if (!can(p, permission, target)) throw new ForbiddenError(permission);
}

/** Maker-checker: the person who created a record cannot approve it. */
export function assertNotMaker(p: Principal, makerUserId: string | null | undefined, action = "approve") {
  if (makerUserId && makerUserId === p.userId) {
    throw new ForbiddenError(`maker-checker: the creator cannot ${action} the same record`);
  }
}

/**
 * Financial-entity filter for a permission: tenant-wide, or the entities
 * reported by covered org units, or explicitly assigned entities.
 * Use in SQL as: (all OR reporting_org_unit_id = ANY(units) OR id = ANY(entities)).
 */
export function entityFilter(p: Principal, permission: string) {
  const units = new Set<string>();
  const entities = new Set<string>();
  let all = false;
  for (const g of p.grants) {
    if (g.permission !== permission) continue;
    if (g.scopeType === "tenant") all = true;
    else if (g.scopeType === "financial_entity" && g.scopeFinancialEntityId) entities.add(g.scopeFinancialEntityId);
    else for (const id of g.coveredOrgUnits) units.add(id);
  }
  return { all, units: [...units], entities: [...entities], any: all || units.size > 0 || entities.size > 0 };
}
