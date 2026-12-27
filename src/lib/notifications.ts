import type { Tx } from "@/lib/db";

/** In-app notifications. Emails for them are sent after the change is saved (notification-mail.ts). */
export type Notice = { title: string; body?: string; href: string; entityType: string; entityId: string; needsAction?: boolean };

/** Tell people. Returns the new rows' ids so the caller can email them once the transaction commits. */
export async function notify(tx: Tx, userIds: string[], n: Notice): Promise<string[]> {
  const ids = [...new Set(userIds)];
  if (!ids.length) return [];
  const rows = await tx<{ id: string }[]>`
    INSERT INTO notifications (tenant_id, user_id, title, body, href, entity_type, entity_id, needs_action)
    SELECT app_tenant_id(), u.id, ${n.title.slice(0, 120)}, ${(n.body ?? "").slice(0, 300)}, ${n.href}, ${n.entityType}, ${n.entityId}, ${n.needsAction ?? false}
      FROM users u WHERE u.id = ANY(${ids}::uuid[]) AND u.status = 'active' RETURNING id`;
  return rows.map((r) => r.id);
}

/** A decision was made (or the record withdrawn): stop asking everyone else for it. */
export async function resolveNotices(tx: Tx, entityType: string, entityId: string) {
  await tx`UPDATE notifications SET resolved_at = now()
            WHERE entity_type = ${entityType} AND entity_id = ${entityId} AND needs_action AND resolved_at IS NULL`;
}

/**
 * Who should decide: the active users holding a permission nearest to a unit. The unit's own
 * approver is asked before a deanery's or the Diocese's, and the super administrator, who holds
 * every permission, only when nobody else can. Delegates count like the person who delegated.
 */
export async function nearestHolders(tx: Tx, permission: string, orgUnitId: string, exclude: string[] = [], financialEntityId?: string): Promise<string[]> {
  const all = await holders(tx, permission, orgUnitId, exclude, financialEntityId);
  return all.filter((h) => h.distance === all[0].distance).map((h) => h.user_id);
}

/** Every active user holding a permission on a unit (or on the given books), the nearest first (see nearestHolders). */
export async function holders(tx: Tx, permission: string, orgUnitId: string, exclude: string[] = [], financialEntityId?: string) {
  return tx<{ user_id: string; name: string; distance: number }[]>`
    WITH held AS (
      SELECT ra.user_id, ra.role_id, ra.scope_type, ra.scope_org_unit_id, ra.scope_financial_entity_id, ra.include_descendants, ra.valid_from, ra.valid_to FROM role_assignments ra
      UNION ALL
      SELECT d.delegate_user_id, ra.role_id, ra.scope_type, ra.scope_org_unit_id, ra.scope_financial_entity_id, ra.include_descendants, ra.valid_from, ra.valid_to
        FROM delegations d JOIN role_assignments ra ON ra.id = d.role_assignment_id
       WHERE d.revoked_at IS NULL AND d.valid_from <= now() AND d.valid_to > now()
    ), able AS (
      SELECT h.user_id, min(CASE WHEN r.code = 'super_administrator' THEN 1000
                                 WHEN h.scope_type = 'tenant' THEN 100
                                 WHEN h.scope_type = 'financial_entity' THEN 0 ELSE near.depth END) AS distance
        FROM held h JOIN roles r ON r.id = h.role_id
        JOIN role_permissions rp ON rp.role_id = r.id AND rp.permission_code = ${permission}
        JOIN users u ON u.id = h.user_id AND u.status = 'active'
        LEFT JOIN LATERAL (SELECT d.depth FROM org_unit_descendants(h.scope_org_unit_id) d
                            WHERE h.scope_type = 'org_unit' AND d.org_unit_id = ${orgUnitId} AND (h.include_descendants OR d.depth = 0)
                            LIMIT 1) near ON true
       WHERE h.valid_from <= now() AND (h.valid_to IS NULL OR h.valid_to > now())
         AND (h.scope_type = 'tenant' OR near.depth IS NOT NULL OR (h.scope_type = 'financial_entity' AND h.scope_financial_entity_id = ${financialEntityId ?? null}::uuid))
         AND h.user_id <> ALL(${exclude}::uuid[])
         AND NOT EXISTS (SELECT 1 FROM user_permission_denials x WHERE x.user_id = h.user_id AND x.permission_code = ${permission}
                          AND x.valid_from <= now() AND (x.valid_to IS NULL OR x.valid_to > now()))
       GROUP BY h.user_id
    )
    SELECT a.user_id, u.display_name AS name, a.distance::int AS distance FROM able a JOIN users u ON u.id = a.user_id ORDER BY a.distance, u.display_name`;
}

export type NoticeRow = {
  id: string; title: string; body: string; href: string; needs_action: boolean; created_at: string; read: boolean; open: boolean;
};

export async function myNotices(tx: Tx, userId: string, limit = 30) {
  return tx<NoticeRow[]>`
    SELECT id, title, body, href, needs_action, created_at::text, read_at IS NOT NULL AS read,
           needs_action AND resolved_at IS NULL AS open
      FROM notifications WHERE user_id = ${userId} ORDER BY created_at DESC LIMIT ${limit}`;
}

/** Badge numbers for the shell: unread messages, and decisions waiting for this person. */
export async function noticeCounts(tx: Tx, userId: string) {
  const [c] = await tx<{ unread: number; waiting: number }[]>`
    SELECT count(*) FILTER (WHERE read_at IS NULL)::int AS unread,
           count(DISTINCT entity_id) FILTER (WHERE needs_action AND resolved_at IS NULL)::int AS waiting
      FROM notifications WHERE user_id = ${userId}`;
  return c;
}
