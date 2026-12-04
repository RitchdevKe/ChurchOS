import type { Tx } from "@/lib/db";

export type RoleRow = {
  id: string; code: string; name: string; description: string; requires_mfa: boolean; is_system: boolean;
  perms: string[]; holders: number;
};

export function loadRoles(tx: Tx) {
  return tx<RoleRow[]>`
    SELECT r.id, r.code, r.name, r.description, r.requires_mfa, r.is_system,
           coalesce((SELECT array_agg(rp.permission_code ORDER BY rp.permission_code) FROM role_permissions rp WHERE rp.role_id = r.id), '{}') AS perms,
           (SELECT count(DISTINCT ra.user_id)::int FROM role_assignments ra
             WHERE ra.role_id = r.id AND ra.valid_from <= now() AND (ra.valid_to IS NULL OR ra.valid_to > now())) AS holders
      FROM roles r ORDER BY r.name`;
}

/** Roles the user holds now (direct or delegated). */
export async function heldRoles(tx: Tx, userId: string) {
  const rows = await tx<{ role_id: string }[]>`
    SELECT ra.role_id FROM role_assignments ra
     WHERE ra.user_id = ${userId} AND ra.valid_from <= now() AND (ra.valid_to IS NULL OR ra.valid_to > now())
    UNION
    SELECT ra.role_id FROM delegations d JOIN role_assignments ra ON ra.id = d.role_assignment_id
     WHERE d.delegate_user_id = ${userId} AND d.revoked_at IS NULL AND d.valid_from <= now() AND d.valid_to > now()`;
  return new Set(rows.map((r) => r.role_id));
}
