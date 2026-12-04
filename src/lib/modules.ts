/**
 * The 10 Church OS modules: fixed names and order (blueprint §4).
 *
 * Each module has about five submodules (sidebar entries). Each submodule
 * groups related features, shown as tabs on its page. Blueprint feature
 * names are mapped into these groups; nothing from §7 is dropped.
 * `ready` marks features built so far; others show their planned phase.
 */
export type Feature = { slug: string; label: string; phase: number; ready?: boolean };
export type SubModule = { slug: string; label: string; features: Feature[]; permission?: string };
export type ModuleDef = { id: string; slug: string; label: string; icon: string; permPrefix: string; subs: SubModule[] };

const f = (slug: string, label: string, phase: number, ready = false): Feature => ({ slug, label, phase, ready });

export const MODULES: ModuleDef[] = [
  { id: "dashboard", slug: "dashboard", label: "Dashboard", icon: "LayoutDashboard", permPrefix: "dashboard", subs: [
    { slug: "", label: "Overview", permission: "dashboard.dashboard.view", features: [
      f("overview", "Overview", 1, true), f("financial-kpis", "Financial KPIs", 2), f("operational-kpis", "Operational KPIs", 4)] },
    { slug: "queues", label: "Workflow queues", features: [
      f("verification", "Collection verification", 2), f("approvals", "Approvals", 2), f("payments", "Payment batches", 3)] },
    { slug: "alerts", label: "Alerts & exceptions", features: [
      f("submissions", "Missing submissions", 2), f("variances", "Variances", 2), f("expiries", "Expiring documents", 4)] },
    { slug: "workspace", label: "My workspace", features: [
      f("tasks", "Assigned tasks", 2), f("pinned", "Pinned reports", 6), f("recent", "Recent records", 2)] },
  ]},

  // Registration keeps six groups: it is the master registry for every other module.
  { id: "registration", slug: "registration", label: "Registration", icon: "UserPlus", permPrefix: "registration", subs: [
    { slug: "organisation", label: "Organisation", permission: "registration.org_unit.view", features: [
      f("units", "Structure & transfers", 1, true), f("governance", "Governance", 1, true)] },
    { slug: "people", label: "People & users", features: [
      f("users", "User accounts", 1, true), f("personnel", "Personnel", 1)] },
    { slug: "financial-structure", label: "Financial structure", features: [
      f("entities", "Financial entities", 1, true), f("legal-owners", "Legal owners", 1, true),
      f("funds", "Funds", 1, true), f("banks", "Bank accounts", 2)] },
    { slug: "assets", label: "Assets & property", features: [
      f("assets", "Assets", 4), f("vehicles", "Vehicles", 4), f("properties", "Land & buildings", 4)] },
    { slug: "institutions", label: "Institutions", features: [
      f("register", "Institution register", 4), f("relationships", "Owner, sponsor & operator", 4)] },
    { slug: "partners", label: "Suppliers & donors", features: [
      f("suppliers", "Suppliers", 3), f("donors", "Donors", 2)] },
  ]},

  { id: "finance", slug: "finance", label: "Finance", icon: "Wallet", permPrefix: "finance", subs: [
    { slug: "collections", label: "Collections", features: [
      f("capture", "Capture", 2), f("verification", "Verification", 2), f("consolidation", "Consolidation", 2)] },
    { slug: "allocations", label: "Allocations & remittances", features: [
      f("rules", "Allocation rules", 2), f("remittances", "Remittances", 2), f("settlement", "Receipt confirmation", 2)] },
    { slug: "income", label: "Income & receipts", features: [
      f("receipts", "Receipts", 2), f("donations", "Donations & grants", 2), f("refunds", "Reversals & refunds", 2)] },
    { slug: "budgets", label: "Budgets", features: [
      f("annual", "Annual budgets", 2), f("phasing", "Phasing & revisions", 2), f("variance", "Budget vs actual", 2)] },
    { slug: "funds-cash", label: "Funds & cash", features: [
      f("funds", "Funds monitoring", 2), f("cash", "Cash position", 2), f("forecast", "Forecast", 2)] },
  ]},

  { id: "expenditure", slug: "expenditure", label: "Expenditure", icon: "Receipt", permPrefix: "expenditure", subs: [
    { slug: "requests", label: "Requests", features: [
      f("requests", "Expense requests", 3), f("budget-checks", "Budget checks", 3)] },
    { slug: "procurement", label: "Procurement", features: [
      f("quotations", "Quotations", 3), f("orders", "Purchase orders", 3), f("suppliers", "Supplier performance", 3)] },
    { slug: "receipts-invoices", label: "Receipts & invoices", features: [
      f("receipts", "Goods & services receipt", 3), f("invoices", "Supplier invoices", 3)] },
    { slug: "payments", label: "Payments", features: [
      f("vouchers", "Payment vouchers", 3), f("batches", "Payment batches", 3)] },
    { slug: "petty-cash", label: "Petty cash & imprest", features: [
      f("floats", "Floats", 3), f("imprest", "Imprest", 3), f("retirement", "Retirement", 3)] },
  ]},

  { id: "accounting", slug: "accounting", label: "Accounting", icon: "BookOpen", permPrefix: "accounting", subs: [
    { slug: "chart-of-accounts", label: "Chart of accounts", features: [
      f("accounts", "Accounts", 2), f("mappings", "Posting mappings", 2)] },
    { slug: "journals", label: "Journals & ledger", features: [
      f("journals", "Journals", 2), f("ledger", "General ledger", 2), f("trial-balance", "Trial balance", 2)] },
    { slug: "cash-bank", label: "Cash & bank", features: [
      f("cashbooks", "Cashbooks", 2), f("reconciliation", "Reconciliation", 2)] },
    { slug: "subledgers", label: "Subledgers & inter-entity", features: [
      f("payables", "Payables & receivables", 3), f("inter-entity", "Inter-entity", 2),
      f("fixed-assets", "Fixed assets", 4), f("tax", "Tax", 5)] },
    { slug: "close", label: "Close & statements", features: [
      f("periods", "Periods", 2), f("statements", "Statements", 2), f("consolidation", "Consolidation", 2)] },
  ]},

  { id: "operations", slug: "operations", label: "Operations", icon: "Building2", permPrefix: "operations", subs: [
    { slug: "assets", label: "Assets & property", features: [
      f("assets", "Asset lifecycle", 4), f("property", "Property & leases", 4)] },
    { slug: "fleet", label: "Fleet", features: [
      f("vehicles", "Vehicles & drivers", 4), f("trips", "Trips", 4), f("fuel", "Fuel", 4),
      f("maintenance", "Servicing", 4), f("insurance", "Insurance", 4)] },
    { slug: "facilities", label: "Facilities & maintenance", features: [
      f("requests", "Requests & work orders", 4), f("preventive", "Preventive schedule", 4)] },
    { slug: "inventory", label: "Stores & inventory", features: [
      f("stock", "Stock", 4), f("movements", "Movements", 4), f("counts", "Stock counts", 4)] },
    { slug: "institutions", label: "Institutions", features: [
      f("profiles", "Profiles", 4), f("indicators", "Indicators & compliance", 4)] },
  ]},

  { id: "hr_payroll", slug: "hr-payroll", label: "HR & Payroll", icon: "Users", permPrefix: "hr_payroll", subs: [
    { slug: "personnel", label: "Personnel & employment", features: [
      f("profiles", "Profiles", 5), f("recruitment", "Recruitment", 5), f("contracts", "Contracts & positions", 5), f("performance", "Performance", 5)] },
    { slug: "time-leave", label: "Time & leave", features: [
      f("attendance", "Attendance", 5), f("leave", "Leave", 5)] },
    { slug: "pay-benefits", label: "Pay & benefits", features: [
      f("components", "Pay components", 5), f("benefits", "Benefits & allowances", 5)] },
    { slug: "payroll", label: "Payroll", features: [
      f("runs", "Payroll runs", 5), f("payslips", "Payslips", 5), f("accounting", "Payroll accounting", 5)] },
    { slug: "statutory", label: "Statutory", features: [
      f("rates", "Rate tables", 5), f("returns", "Returns & schedules", 5)] },
  ]},

  { id: "communications", slug: "communications", label: "Communications", icon: "MessageSquare", permPrefix: "communications", subs: [
    { slug: "announcements", label: "Announcements", features: [
      f("announcements", "Announcements", 6), f("internal", "Memos & circulars", 6)] },
    { slug: "messaging", label: "Messaging", features: [
      f("messages", "SMS, email & WhatsApp", 6), f("notifications", "Notifications", 6)] },
    { slug: "campaigns", label: "Campaigns & requests", features: [
      f("campaigns", "Campaigns", 6), f("requests", "Communication requests", 6)] },
    { slug: "audiences", label: "Audiences & templates", features: [
      f("groups", "Contact groups", 6), f("consent", "Consent & opt-outs", 6), f("templates", "Templates", 6)] },
    { slug: "schedule", label: "Scheduling & analytics", features: [
      f("calendar", "Scheduling", 6), f("analytics", "Analytics", 6)] },
  ]},

  { id: "reports", slug: "reports", label: "Reports", icon: "BarChart3", permPrefix: "reports", subs: [
    { slug: "financial", label: "Financial & budget", features: [
      f("statements", "Statements", 2), f("budget", "Budget", 2), f("funds", "Funds", 2)] },
    { slug: "collections", label: "Collections & expenditure", features: [
      f("collections", "Collections", 2), f("remittances", "Remittances", 2), f("expenditure", "Expenditure", 3)] },
    { slug: "operations", label: "Operations & HR", features: [
      f("assets", "Assets & fleet", 4), f("institutions", "Institutions", 4), f("hr", "HR & payroll", 5)] },
    { slug: "audit", label: "Audit & compliance", features: [
      f("access", "Access reviews", 2), f("exceptions", "Exceptions", 2)] },
    { slug: "custom", label: "Custom & scheduled", features: [
      f("saved", "Saved reports", 6), f("scheduled", "Scheduled delivery", 6)] },
  ]},

  { id: "settings", slug: "settings", label: "Settings", icon: "Settings", permPrefix: "settings", subs: [
    { slug: "general", label: "General", permission: "settings.general.view", features: [
      f("general", "Diocese & locale", 1, true), f("documents", "Documents & numbering", 2), f("subscription", "Subscription", 7)] },
    { slug: "access", label: "Users & access", permission: "settings.access.view", features: [
      f("access", "Roles & assignments", 1, true), f("security", "Security & MFA", 7)] },
    { slug: "workflows", label: "Workflows & policies", features: [
      f("approvals", "Approval routes", 2), f("finance", "Finance policies", 2), f("accounting", "Accounting", 2),
      f("operations", "Operations", 4), f("hr", "HR & payroll", 5)] },
    { slug: "audit", label: "Audit", permission: "settings.audit.view", features: [
      f("trail", "Audit trail", 1, true), f("findings", "Findings & actions", 7)] },
    { slug: "integrations", label: "Integrations", features: [
      f("mpesa", "M-Pesa", 7), f("banks", "Bank feeds", 7), f("messaging", "SMS, email & WhatsApp", 6)] },
  ]},
];

export function moduleBySlug(slug: string) {
  return MODULES.find((m) => m.slug === slug);
}

export function subHref(m: ModuleDef, s: SubModule) {
  return s.slug ? `/${m.slug}/${s.slug}` : `/${m.slug}`;
}

export function findSub(moduleSlug: string, subSlug: string) {
  const m = moduleBySlug(moduleSlug);
  const s = m?.subs.find((x) => x.slug === subSlug);
  return m && s ? { m, s } : null;
}

/** A submodule is "ready" when at least one of its features is built. */
export function subReady(s: SubModule) {
  return s.features.some((x) => x.ready);
}

export function subPhase(s: SubModule) {
  return Math.min(...s.features.map((x) => x.phase));
}
