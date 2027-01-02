/**
 * The Church OS modules in fixed order: the blueprint's ten (§4) plus
 * Assets and Fleet, added at the Diocese's request after Operations, and Welfare
 * (education and health of priests and seminarians) before HR & Payroll.
 *
 * Each module has about five submodules (sidebar entries). Each submodule
 * groups related features, shown as tabs on its page. Blueprint feature
 * names are mapped into these groups; nothing from §7 is dropped.
 * `ready` marks features built so far; others show their planned phase.
 *
 * Refactor of 2026-12-23: the owner's 15 points replace the blueprint's scope. `retired` modules
 * and submodules have left the menu; their code and records stay until the owner confirms removal.
 */
export type Feature = { slug: string; label: string; phase: number; ready?: boolean };
/** `href`: a page kept at its own address. `everyone`: needs no permission, so it is in every person's menu. */
export type SubModule = { href?: string; everyone?: boolean; slug: string; label: string; features: Feature[]; permission?: string; blurb?: string; retired?: boolean };
export type ModuleDef = { id: string; slug: string; label: string; icon: string; permPrefix: string; subs: SubModule[]; retired?: boolean };

const f = (slug: string, label: string, phase: number, ready = false): Feature => ({ slug, label, phase, ready });

export const MODULES: ModuleDef[] = [
  { id: "dashboard", slug: "dashboard", label: "Dashboard", icon: "LayoutDashboard", permPrefix: "dashboard", subs: [
    { slug: "quick-stats", label: "Quick stats", href: "/home", everyone: true, features: [
      f("home", "Quick stats", 1, true), f("requests", "My requests", 1, true), f("desk", "Department desk", 1, true),
      f("approvals", "Approvals", 1, true), f("notifications", "Notifications", 1, true)] },
    { slug: "", label: "Overview", permission: "dashboard.dashboard.view", features: [
      f("overview", "Overview", 1, true), f("financial-kpis", "Financial KPIs", 2, true), f("operational-kpis", "Operational KPIs", 4, true)] },
    { slug: "queues", label: "Workflow queues", permission: "dashboard.dashboard.view", features: [
      f("verification", "Collection verification", 2, true), f("approvals", "Approvals", 2, true), f("payments", "Payment batches", 3)] },
    { slug: "alerts", label: "Alerts & exceptions", features: [
      f("submissions", "Missing submissions", 2), f("variances", "Variances", 2), f("expiries", "Expiring documents", 4)] },
    { slug: "workspace", label: "My workspace", features: [
      f("tasks", "Assigned tasks", 2), f("pinned", "Pinned reports", 6), f("recent", "Recent records", 2)] },
  ]},

  // Registration is the master registry for every other module: each record is registered once, with an owner.
  { id: "registration", slug: "registration", label: "Registration", icon: "UserPlus", permPrefix: "registration", subs: [
    { slug: "registry", label: "Registry", permission: "registration.registry.view",
      blurb: "Every master record registered once, with a registration number, an owning unit and a named steward. Every trip, collection, journal and fuel entry traces back here, and the database logs every change.", features: [
      f("records", "Registered records", 1, true), f("changes", "Change log", 1, true), f("health", "Traceability checks", 1, true)] },
    { slug: "organisation", label: "Organisation", permission: "registration.org_unit.view", features: [
      f("units", "Structure & transfers", 1, true), f("governance", "Governance", 1, true)] },
    { slug: "people", label: "People & users", features: [
      f("users", "User accounts", 1, true), f("personnel", "People", 1, true)] },
    { slug: "financial-structure", label: "Financial structure", features: [
      f("entities", "Financial entities", 1, true), f("legal-owners", "Legal owners", 1, true),
      f("funds", "Funds", 1, true), f("banks", "Bank accounts", 2, true)] },
    { slug: "partners", label: "Outside organisations", features: [
      f("suppliers", "Organisations", 3, true), f("donors", "Donors", 2, true)] },
  ]},

  { id: "finance", slug: "finance", label: "Finance", icon: "Wallet", permPrefix: "finance", subs: [
    { slug: "collections", label: "Collections", permission: "finance.collection.view",
      blurb: "Sunday and special collections from every outstation and parish: captured on the spot (even offline), verified by the parish against the deposit, then posted to the parish books.", features: [
      f("capture", "Capture", 2, true), f("verification", "Verification", 2, true), f("consolidation", "Consolidation", 2, true),
      f("categories", "Categories", 2, true)] },
    { slug: "allocations", label: "Allocations & remittances", features: [
      f("rules", "Allocation rules", 2), f("remittances", "Remittances", 2), f("settlement", "Receipt confirmation", 2)] },
    { slug: "income", label: "Income & receipts", features: [
      f("receipts", "Receipts", 2), f("donations", "Donations & grants", 2), f("refunds", "Reversals & refunds", 2)] },
    { slug: "receivables", label: "Invoices", permission: "finance.receivable.view", features: [
      f("list", "Invoices", 2, true), f("ageing", "Who owes us", 2, true), f("payments", "Money received", 2, true)] },
    { slug: "payables", label: "Bills to pay", permission: "finance.payable.view", features: [
      f("list", "Bills", 2, true), f("ageing", "Whom we owe", 2, true), f("payments", "Payments", 2, true), f("premiums", "Insurance to post", 2, true)] },
    { slug: "budgets", label: "Budgets", permission: "finance.budget.view", features: [
      f("annual", "Yearly budgets", 2, true), f("variance", "Monthly limits", 2, true)] },
    { slug: "funds-cash", label: "Funds & cash", features: [
      f("funds", "Funds monitoring", 2), f("cash", "Cash position", 2), f("forecast", "Forecast", 2)] },
  ]},

  { id: "expenditure", slug: "expenditure", label: "Expenditure", icon: "Receipt", permPrefix: "expenditure", subs: [
    { slug: "requests", label: "Requests", permission: "expenditure.request.view", features: [
      f("requests", "Expense requests", 3, true), f("budget-checks", "Budget checks", 3, true)] },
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
    { slug: "chart-of-accounts", label: "Chart of accounts", permission: "accounting.journal.view",
      blurb: "The accounts of each set of books. Start from the church template, or bring your chart and opening balances across from QuickBooks.", features: [
      f("accounts", "Accounts", 2, true), f("import", "QuickBooks import", 2, true), f("mappings", "Posting mappings", 2, true)] },
    { slug: "journals", label: "Journals & ledger", permission: "accounting.journal.view",
      blurb: "Balanced double-entry journals: prepared by one person, approved and posted by another. Posted entries are never edited; they are reversed.", features: [
      f("journals", "Journals", 2, true), f("ledger", "General ledger", 2, true), f("trial-balance", "Trial balance", 2, true), f("quickbooks", "QuickBooks", 2, true)] },
    { slug: "cash-bank", label: "Bank statements", permission: "accounting.bank_statement.view",
      blurb: "Load the bank's statement, match it to the books, and have a second person sign it off.", features: [
      f("statements", "Statements", 2, true)] },
    { slug: "subledgers", label: "Subledgers & inter-entity", features: [
      f("payables", "Payables & receivables", 3), f("inter-entity", "Inter-entity", 2),
      f("fixed-assets", "Fixed assets", 4), f("tax", "Tax", 5)] },
    { slug: "statements", label: "Financial statements", permission: "accounting.journal.view",
      blurb: "What came in and went out, and what these books own and owe, from posted journals.", features: [
      f("income", "Income statement", 2, true), f("balance", "Balance sheet", 2, true)] },
    { slug: "close", label: "Month-end close", permission: "accounting.period.view",
      blurb: "Monthly accounting periods. A closed period takes no more postings; reopening needs higher authority and a recorded reason.", features: [
      f("periods", "Periods", 2, true), f("consolidation", "Consolidation", 2)] },
  ]},

  { id: "operations", slug: "operations", label: "Operations", icon: "Building2", permPrefix: "operations", retired: true, subs: [
    { slug: "facilities", label: "Facilities & maintenance", features: [
      f("requests", "Requests & work orders", 4), f("preventive", "Preventive schedule", 4)] },
    { slug: "inventory", label: "Stores & inventory", features: [
      f("stock", "Stock", 4), f("movements", "Movements", 4), f("counts", "Stock counts", 4)] },
  ]},

  // Assets: land and buildings, and the institutions the Church owns, sponsors or
  // runs. Register and oversee only: no student or patient records (blueprint).
  { id: "assets", slug: "assets", label: "Assets", icon: "Landmark", permPrefix: "assets", retired: true, subs: [
    { slug: "", label: "Overview", permission: "assets.register.view",
      blurb: "Every property and institution in your scope: where it is, who holds title, who runs it, and what needs renewing.", features: [
      f("overview", "Portfolio", 4, true), f("map", "Map", 4, true), f("expiring", "Expiring documents", 4, true)] },
    { slug: "properties", label: "Properties", permission: "assets.register.view",
      blurb: "Land and buildings: title, title holder, custodian, value, leases and title evidence.", features: [
      f("register", "Property register", 4, true), f("valuations", "Valuations", 4, true), f("leases", "Leases & tenancies", 4, true),
      f("documents", "Title & documents", 4, true)] },
    { slug: "schools", label: "Schools", permission: "assets.register.view",
      blurb: "Catholic-sponsored and church-owned schools: owner, sponsor and operator kept apart, registration, compliance and aggregate indicators only.", features: [
      f("register", "School register", 4, true), f("compliance", "Compliance", 4, true), f("indicators", "Indicators", 4, true)] },
    { slug: "health", label: "Health facilities", permission: "assets.register.view",
      blurb: "Hospitals, health centres and dispensaries: KEPH level, licensing, SHA status, compliance and aggregate indicators only.", features: [
      f("register", "Facility register", 4, true), f("compliance", "Licences & compliance", 4, true), f("indicators", "Indicators", 4, true)] },
    { slug: "institutions", label: "Other institutions", permission: "assets.register.view",
      blurb: "Children's homes, seminaries, retreat and social centres, media and other works.", features: [
      f("register", "Institution register", 4, true), f("compliance", "Compliance", 4, true), f("indicators", "Indicators", 4, true)] },
    { slug: "equipment", label: "Equipment & movables", features: [
      f("register", "Equipment register", 4), f("depreciation", "Depreciation", 4), f("disposals", "Disposals", 4)] },
  ]},

  // Fleet: the diocese controls the register, custody, insurance and
  // disposal; parishes use the vehicles. Live positions come from a tracking API.
  { id: "fleet", slug: "fleet", label: "Fleet", icon: "Truck", permPrefix: "fleet", subs: [
    { slug: "", label: "Vehicles", permission: "fleet.vehicle.view",
      blurb: "Every vehicle, where it is now, who holds it, what it is worth and whether it is insured.", features: [
      f("map", "Live map", 4, true), f("vehicles", "Vehicles", 4, true), f("valuations", "Valuations", 4, true),
      f("custody", "Custody", 4, true), f("tracking", "Tracking devices", 4, true)] },
    { slug: "insurance", label: "Insurance", permission: "fleet.insurance.view",
      blurb: "Cover status, premiums paid and owing, renewals priced from the latest valuation, claims from accident to settlement, and premium rates.", features: [
      f("overview", "Overview", 4, true), f("premiums", "Premiums & payments", 4, true), f("policies", "Policies", 4, true), f("renewals", "Renewals", 4, true),
      f("claims", "Claims", 4, true), f("rates", "Premium rates", 4, true)] },
    { slug: "logistics", label: "Trips & workbook", permission: "fleet.trip.view",
      blurb: "Vehicle requests approved by the head of department and then the transport office, the workbook of vehicles leaving and returning, and drivers with their NTSA licences.", features: [
      f("requests", "Vehicle requests", 4, true), f("trips", "Workbook", 4, true), f("drivers", "Drivers & licences", 4, true)] },
    { slug: "upkeep", label: "Fuel & servicing", permission: "fleet.upkeep.view",
      blurb: "Fuel and consumption, servicing and repairs with what is due next, and inspections, speed governors and permits.", features: [
      f("fuel", "Fuel", 4, true), f("servicing", "Servicing", 4, true), f("inspection", "Inspection & licensing", 4, true)] },
    { slug: "leasing", label: "Associations & leasing", retired: true, permission: "fleet.lease.view",
      blurb: "Vehicles held by associations (CMA, CWA, PMC, YASA, youth), vehicles leased to them or hired out by them, and the money due and received.", features: [
      f("associations", "Associations & vehicles", 4, true), f("leases", "Leases & hire-outs", 4, true), f("money", "Charges & receipts", 4, true)] },
  ]},

  { id: "welfare", slug: "welfare", label: "Welfare", icon: "HeartHandshake", permPrefix: "welfare", subs: [
    { slug: "", label: "Education", permission: "welfare.study.view",
      blurb: "Priests furthering their studies and seminarians in formation, in Kenya and abroad: fees, upkeep and travel, scholarships and the reports sponsors expect.", features: [
      f("students", "Students", 4, true), f("expenses", "Fees & expenses", 4, true), f("scholarships", "Scholarships & reports", 4, true)] },
    { slug: "health-insurance", label: "Health insurance", permission: "welfare.health.view",
      blurb: "Medical schemes the Diocese uses, who is covered and who is not, and medical bills from request to payment.", features: [
      f("cover", "Cover", 4, true), f("schemes", "Schemes", 4, true), f("bills", "Medical bills", 4, true)] },
    { slug: "clergy", label: "Priests & allowances", permission: "welfare.clergy.view",
      blurb: "Where each priest is in ministry, the monthly allowances approved for them, and the list HR pays from.", features: [
      f("priests", "Priests", 4, true), f("monthly", "Monthly allowances", 4, true)] },
  ]},

  { id: "hr_payroll", slug: "hr-payroll", label: "HR & Payroll", icon: "Users", permPrefix: "hr_payroll", retired: true, subs: [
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

  { id: "communications", slug: "communications", label: "Communications", icon: "MessageSquare", permPrefix: "communications", retired: true, subs: [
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

  { id: "reports", slug: "reports", label: "Reports", icon: "BarChart3", permPrefix: "reports", retired: true, subs: [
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

  // Settings is role-based administration: every page checks its own permission,
  // and every change is written to the audit trail.
  { id: "settings", slug: "settings", label: "Settings", icon: "Settings", permPrefix: "settings", subs: [
    { slug: "profile", label: "Profile", permission: "settings.general.view",
      blurb: "Diocese identity, official contacts, branding used on statements and receipts, and locale.", features: [
      f("profile", "Diocese profile", 1, true), f("branding", "Branding", 1, true), f("locale", "Locale & terminology", 1, true)] },
    { slug: "roles", label: "Roles", permission: "settings.access.view",
      blurb: "Roles, who holds them and for which scope, approval limits, delegations and sign-in security.", features: [
      f("matrix", "Role matrix", 1, true), f("assignments", "Assignments", 1, true),
      f("delegations", "Delegations", 1, true), f("security", "Security & MFA", 1, true)] },
    { slug: "permissions", label: "Permissions", permission: "settings.access.view",
      blurb: "Fine-grained permissions per role, with optional restrictions for an individual user.", features: [
      f("permissions", "Module permissions", 1, true)] },
    { slug: "widgets", label: "Widgets", permission: "settings.access.view",
      blurb: "Which dashboard panels each role sees. Visibility never grants access to data.", features: [
      f("widgets", "Dashboard widgets", 1, true)] },
    { slug: "rules", label: "Rules & rates", permission: "settings.policy.view",
      blurb: "Versioned, effective-dated policies. A new version takes effect only after a second person approves it.", features: [
      f("approvals", "Approval thresholds", 1, true), f("statutory", "Statutory rates", 1, true), f("numbering", "Document numbering", 1, true)] },
    { slug: "integrations", label: "Integrations", permission: "settings.integration.view",
      blurb: "Payment, bank and messaging connections. Secrets stay in the secrets manager; only references are stored here.", features: [
      f("payments", "Payments & banks", 1, true), f("messaging", "Messaging", 1, true), f("tracking", "Vehicle tracking", 4, true)] },
    { slug: "audit", label: "Audit trail", permission: "settings.audit.view",
      blurb: "Append-only, hash-chained record of sign-ins, changes, approvals and exports.", features: [
      f("trail", "Audit trail", 1, true), f("findings", "Findings & actions", 7)] },
  ]},
];

/** What the menu shows: current modules, and only the parts of them that work. */
export const MENU: ModuleDef[] = MODULES.filter((m) => !m.retired)
  .map((m) => ({ ...m, subs: m.subs.filter((s) => !s.retired && subReady(s)) }))
  .filter((m) => m.subs.length > 0);

/**
 * The sidebar: the same pages, grouped by the work people come to do rather than by module.
 * Each entry is "module/submodule"; a label is given only where the page's own name is unclear in the menu.
 * A test checks that every page in MENU appears here exactly once.
 */
type MenuEntry = { page: string; label?: string; also?: string[] };
export const MENU_GROUPS: { id: string; label: string; icon: string; entries: MenuEntry[] }[] = [
  { id: "dashboard", label: "Dashboard", icon: "LayoutDashboard", entries: [
    { page: "dashboard/" }, { page: "dashboard/quick-stats", also: ["/requests", "/approvals", "/notifications"] }] },
  { id: "vehicles", label: "Vehicles", icon: "Truck", entries: [
    { page: "fleet/", label: "Vehicle register" }, { page: "fleet/insurance" }, { page: "fleet/logistics", also: ["/fleet/trips"] }, { page: "fleet/upkeep" }] },
  { id: "money", label: "Money", icon: "Wallet", entries: [
    { page: "finance/collections" }, { page: "finance/receivables", also: ["/finance/payments", "/finance/accounts"] }, { page: "finance/payables" }, { page: "finance/budgets" }, { page: "expenditure/requests", label: "Spending requests" },
    { page: "dashboard/queues", label: "Finance queues" }] },
  { id: "accounts", label: "Accounts", icon: "BookOpen", entries: [
    { page: "accounting/chart-of-accounts" }, { page: "accounting/journals" }, { page: "accounting/cash-bank" }, { page: "accounting/statements" }, { page: "accounting/close" }] },
  { id: "welfare", label: "Welfare", icon: "HeartHandshake", entries: [{ page: "welfare/clergy" }, { page: "welfare/" }, { page: "welfare/health-insurance" }] },
  { id: "records", label: "People & records", icon: "Users", entries: [
    { page: "registration/people" }, { page: "registration/organisation" }, { page: "registration/financial-structure" }, { page: "registration/partners" },
    { page: "registration/registry", label: "All records" }] },
  { id: "admin", label: "Administration", icon: "Settings", entries: [
    { page: "settings/profile", label: "Diocese profile" }, { page: "settings/roles" }, { page: "settings/permissions" },
    { page: "settings/widgets", label: "Dashboard panels" }, { page: "settings/rules" }, { page: "settings/integrations" }, { page: "settings/audit" }] },
];

/** The menu for one person: `allowed` decides each page; empty groups are left out. */
export function menuFor(allowed: (m: ModuleDef, s: SubModule) => boolean) {
  return MENU_GROUPS.map((g) => ({
    id: g.id, label: g.label, icon: g.icon,
    links: g.entries.flatMap((e) => {
      const [slug, sub] = e.page.split("/");
      const m = MENU.find((x) => x.slug === slug), s = m?.subs.find((x) => x.slug === sub);
      return m && s && allowed(m, s) ? [{ label: e.label ?? s.label, href: subHref(m, s), also: e.also }] : [];
    }),
  })).filter((g) => g.links.length > 0);
}

export function moduleBySlug(slug: string) {
  return MODULES.find((m) => m.slug === slug);
}

export function subHref(m: ModuleDef, s: SubModule) {
  return s.href ?? (s.slug ? `/${m.slug}/${s.slug}` : `/${m.slug}`);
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
