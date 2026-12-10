import type { Tx } from "@/lib/db";

/**
 * Dashboard widgets that can be shown or hidden per role. Visibility is a
 * display preference only: every widget still loads data through the
 * user's own permissions and scope.
 */
export type WidgetDef = { code: string; label: string; description: string; category: "Overview" | "Finance" | "Workflow" | "My account" };

export const WIDGETS: WidgetDef[] = [
  { code: "kpi-structure", label: "Structure KPI", description: "Parishes, outstations and deaneries in scope", category: "Overview" },
  { code: "kpi-collections", label: "Collections this month", description: "Verified and posted collection batches this month", category: "Finance" },
  { code: "kpi-remittances", label: "Posted expenses this month", description: "Net expense debits in posted journals this month", category: "Finance" },
  { code: "kpi-awaiting", label: "Open expense requests", description: "Requests with funds reserved", category: "Workflow" },
  { code: "chart-collections", label: "Collections this year", description: "Monthly confirmed and posted collections", category: "Finance" },
  { code: "chart-categories", label: "Collections by category", description: "Share of Sunday, tithe, harvest and other collections", category: "Finance" },
  { code: "submissions", label: "Submission status", description: "This week's submission state per outstation", category: "Workflow" },
  { code: "fund-mix", label: "Fund mix", description: "Unrestricted, designated and restricted funds in scope", category: "Finance" },
  { code: "priority-actions", label: "Workflow queues", description: "Batches to verify or correct and journals awaiting approval", category: "Workflow" },
  { code: "my-roles", label: "Your roles and scope", description: "The user's active roles and where they apply", category: "My account" },
  { code: "my-activity", label: "Your recent activity", description: "The user's last actions from the audit trail", category: "My account" },
];

export const WIDGET_CATEGORIES = [...new Set(WIDGETS.map((w) => w.category))];

/**
 * Widgets hidden for this user: hidden only when EVERY role the user holds
 * (directly or by delegation) hides it. No setting means visible.
 */
export async function hiddenWidgets(tx: Tx, userId: string): Promise<Set<string>> {
  const rows = await tx<{ widget_code: string }[]>`
    WITH my_roles AS (
      SELECT ra.role_id FROM role_assignments ra
       WHERE ra.user_id = ${userId} AND ra.valid_from <= now() AND (ra.valid_to IS NULL OR ra.valid_to > now())
      UNION
      SELECT ra.role_id FROM delegations d JOIN role_assignments ra ON ra.id = d.role_assignment_id
       WHERE d.delegate_user_id = ${userId} AND d.revoked_at IS NULL AND d.valid_from <= now() AND d.valid_to > now()
         AND ra.valid_from <= now() AND (ra.valid_to IS NULL OR ra.valid_to > now())
    )
    SELECT w.widget_code FROM role_widgets w JOIN my_roles m ON m.role_id = w.role_id
     WHERE NOT w.visible
     GROUP BY w.widget_code
    HAVING count(*) = (SELECT count(*) FROM my_roles)`;
  return new Set(rows.map((r) => r.widget_code));
}
