import type { Tx } from "@/lib/db";

/**
 * Dashboard widgets that can be shown or hidden per role. Visibility is a
 * display preference only: every widget still loads data through the
 * user's own permissions and scope.
 */
export type WidgetDef = { code: string; label: string; description: string; category: "Overview" | "Finance" | "Operations" };

export const WIDGETS: WidgetDef[] = [
  { code: "attention", label: "Needs attention", description: "Late vehicles, lapsed insurance and licences, overdue bills and invoices, books with no open month", category: "Overview" },
  { code: "coming-up", label: "Coming up", description: "Trips, renewals, due dates and priests' returns in the next 30 days", category: "Overview" },
  { code: "kpi-cash", label: "Cash and bank", description: "Cash, bank and M-Pesa balances in the books", category: "Finance" },
  { code: "kpi-collections", label: "Collections, last 30 days", description: "Verified and posted collections, against the 30 days before", category: "Finance" },
  { code: "kpi-owed", label: "Owed to us", description: "Unpaid customer invoices and how much is overdue", category: "Finance" },
  { code: "kpi-bills", label: "We owe", description: "Unpaid bills and how much is overdue", category: "Finance" },
  { code: "chart-money", label: "Money in and out", description: "Posted income and expenses for the last six months", category: "Finance" },
  { code: "chart-categories", label: "Collections by type", description: "Sunday, tithe, harvest and other collections in the last 30 days", category: "Finance" },
  { code: "fleet-today", label: "Vehicles now", description: "Vehicles in use, out now and insured", category: "Operations" },
  { code: "submissions", label: "Outstations this week", description: "Which outstations have sent this week's collection", category: "Operations" },
  { code: "clergy-status", label: "Priests", description: "How many priests are in ministry, studying, on leave or retired", category: "Operations" },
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
