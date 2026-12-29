/**
 * The registry: which records are registered in Registration (master records), what refers to
 * them, and how every other table traces back to a registered record.
 *
 * TABLE_TRACE must name every tenant table. tests/registry.test.ts fails when a table is added
 * without saying how its rows trace back to Registration, so traceability cannot quietly lapse.
 */

export type Kind =
  | "org_unit" | "person" | "user" | "legal_entity" | "financial_entity"
  | "fund" | "vehicle" | "property" | "institution" | "driver" | "association";

export type KindDef = {
  label: string;
  table: string;
  /** Permission that reveals the record's name and trail (people are sensitive). */
  viewPermission: string;
  /** SQL expression for the record's display name; `x` is the record row. */
  nameSql: string;
  href: (id: string) => string;
};

export const KINDS: Record<Kind, KindDef> = {
  org_unit: { label: "Organisational unit", table: "org_units", viewPermission: "registration.org_unit.view",
    nameSql: "x.name", href: () => "/registration/organisation" },
  person: { label: "Person", table: "persons", viewPermission: "registration.person.view",
    nameSql: "concat_ws(' ', x.title, x.full_name)", href: () => "/registration/people?tab=personnel" },
  user: { label: "User account", table: "users", viewPermission: "registration.user.view",
    nameSql: "x.display_name", href: () => "/registration/people?tab=users" },
  legal_entity: { label: "Legal owner", table: "legal_entities", viewPermission: "registration.legal_entity.view",
    nameSql: "x.name", href: () => "/registration/financial-structure?tab=legal-owners" },
  financial_entity: { label: "Financial entity", table: "financial_entities", viewPermission: "registration.financial_entity.view",
    nameSql: "x.name", href: () => "/registration/financial-structure?tab=entities" },
  fund: { label: "Fund", table: "funds", viewPermission: "registration.fund.view",
    nameSql: "x.name", href: () => "/registration/financial-structure?tab=funds" },
  vehicle: { label: "Vehicle", table: "vehicles", viewPermission: "fleet.vehicle.view",
    nameSql: "concat_ws(' ', x.registration_no, x.make, x.model)", href: (id) => `/fleet/vehicles/${id}` },
  property: { label: "Property", table: "properties", viewPermission: "assets.register.view",
    nameSql: "x.name", href: (id) => `/assets/properties/${id}` },
  institution: { label: "Institution", table: "institutions", viewPermission: "assets.register.view",
    nameSql: "x.name", href: (id) => `/assets/institutions/${id}` },
  driver: { label: "Driver", table: "drivers", viewPermission: "fleet.driver.view",
    nameSql: "(SELECT full_name FROM persons WHERE id = x.person_id)", href: () => "/fleet/logistics?tab=drivers" },
  association: { label: "Association", table: "associations", viewPermission: "registration.association.view",
    nameSql: "x.name", href: () => "/fleet/leasing?tab=associations" },
};

export const KIND_ORDER = Object.keys(KINDS) as Kind[];

/** How a table's rows trace back to Registration. */
export type Trace =
  | { registered: Kind }                                  // a master record, registered itself
  | { via: [column: string, target: Kind | string][] }    // the columns that tie it to registered records (or a parent table)
  | { system: string };                                   // platform plumbing, not business data

export const TABLE_TRACE: Record<string, Trace> = {
  // Master records (Registration)
  org_units: { registered: "org_unit" },
  persons: { registered: "person" },
  users: { registered: "user" },
  legal_entities: { registered: "legal_entity" },
  financial_entities: { registered: "financial_entity" },
  funds: { registered: "fund" },
  vehicles: { registered: "vehicle" },
  properties: { registered: "property" },
  institutions: { registered: "institution" },
  drivers: { registered: "driver" },
  associations: { registered: "association" },

  registration_bank_accounts: { via: [["financial_entity_id", "financial_entity"], ["ledger_account_id", "ledger_accounts"], ["owner_id", "user"]] },
  bank_statements: { via: [["bank_account_id", "registration_bank_accounts"], ["financial_entity_id", "financial_entity"], ["created_by", "user"], ["submitted_by", "user"], ["reconciled_by", "user"], ["withdrawn_by", "user"]] },
  bank_statement_lines: { via: [["statement_id", "bank_statements"]] },
  bank_matches: { via: [["statement_line_id", "bank_statement_lines"], ["journal_line_id", "journal_lines"], ["created_by", "user"], ["removed_by", "user"]] },
  bank_opening_items: { via: [["bank_account_id", "registration_bank_accounts"], ["journal_line_id", "journal_lines"], ["created_by", "user"], ["removed_by", "user"]] },
  registration_partners: { via: [["person_id", "person"], ["legal_entity_id", "legal_entity"], ["owner_id", "user"]] },

  // Organisation and governance
  org_unit_relationships: { via: [["child_id", "org_unit"], ["parent_id", "org_unit"]] },
  org_unit_status_history: { via: [["org_unit_id", "org_unit"]] },
  org_unit_financial_entities: { via: [["org_unit_id", "org_unit"], ["financial_entity_id", "financial_entity"]] },
  appointments: { via: [["person_id", "person"], ["org_unit_id", "org_unit"]] },
  councils: { via: [["org_unit_id", "org_unit"]] },
  council_members: { via: [["council_id", "councils"], ["person_id", "person"]] },

  // Access
  roles: { system: "Role catalogue for the diocese" },
  role_permissions: { via: [["role_id", "roles"]] },
  role_assignments: { via: [["user_id", "user"], ["scope_org_unit_id", "org_unit"], ["scope_financial_entity_id", "financial_entity"]] },
  role_widgets: { via: [["role_id", "roles"]] },
  delegations: { via: [["delegator_user_id", "user"], ["delegate_user_id", "user"]] },
  user_permission_denials: { via: [["user_id", "user"]] },
  notifications: { via: [["user_id", "user"]] },
  service_requests: { via: [["requested_by", "user"], ["department_id", "org_unit"], ["assigned_to", "user"], ["appraised_by", "user"], ["decided_by", "user"]] },
  service_request_events: { via: [["request_id", "service_requests"], ["actor_user_id", "user"]] },
  clergy_statuses: { via: [["person_id", "person"], ["created_by", "user"]] },
  clergy_allowances: { via: [["person_id", "person"], ["requested_by", "user"], ["decided_by", "user"]] },
  clergy_deaths: { via: [["person_id", "person"], ["reported_by", "user"], ["decided_by", "user"]] },
  user_invitations: { via: [["user_id", "user"], ["created_by", "user"]] },

  // Settings
  tenant_settings: { system: "Diocese-wide settings" },
  tenant_profiles: { system: "Diocese profile" },
  policy_rules: { system: "Versioned rules and rates (maker-checker)" },
  integrations: { via: [["owner_user_id", "user"]] },

  // Accounting
  ledger_accounts: { via: [["financial_entity_id", "financial_entity"]] },
  posting_mappings: { via: [["financial_entity_id", "financial_entity"], ["fund_id", "fund"]] },
  accounting_periods: { via: [["financial_entity_id", "financial_entity"]] },
  expense_budgets: { via: [["financial_entity_id", "financial_entity"], ["fund_id", "fund"], ["period_id", "accounting_periods"],
    ["account_id", "ledger_accounts"], ["owner_id", "user"], ["approved_by", "user"]] },
  expense_requests: { via: [["budget_id", "expense_budgets"], ["owner_id", "user"]] },
  period_events: { via: [["period_id", "accounting_periods"]] },
  journals: { via: [["financial_entity_id", "financial_entity"]] },
  journal_lines: { via: [["journal_id", "journals"], ["financial_entity_id", "financial_entity"], ["org_unit_id", "org_unit"], ["fund_id", "fund"]] },
  journal_sequences: { system: "Journal number counters" },
  document_sequences: { system: "Document number counters" },

  // Finance
  collection_categories: { system: "Collection categories for the diocese" },
  collection_batches: { via: [["org_unit_id", "org_unit"], ["financial_entity_id", "financial_entity"]] },
  collection_lines: { via: [["batch_id", "collection_batches"]] },
  collection_batch_events: { via: [["batch_id", "collection_batches"]] },

  invoices: { via: [["financial_entity_id", "financial_entity"], ["party_id", "registrations"], ["created_by", "user"], ["decided_by", "user"], ["voided_by", "user"], ["expense_request_id", "expense_requests"]] },
  invoice_lines: { via: [["invoice_id", "invoices"], ["account_id", "ledger_accounts"], ["fund_id", "fund"]] },
  invoice_payments: { via: [["financial_entity_id", "financial_entity"], ["party_id", "registrations"], ["account_id", "ledger_accounts"], ["created_by", "user"], ["decided_by", "user"], ["paid_by", "user"], ["voided_by", "user"]] },
  invoice_payment_lines: { via: [["payment_id", "invoice_payments"], ["invoice_id", "invoices"]] },
  invoice_followups: { via: [["invoice_id", "invoices"], ["created_by", "user"]] },
  annual_budgets: { via: [["financial_entity_id", "financial_entity"], ["fund_id", "fund"], ["account_id", "ledger_accounts"], ["owner_id", "user"], ["approved_by", "user"]] },
  annual_budget_months: { via: [["annual_budget_id", "annual_budgets"], ["period_id", "accounting_periods"]] },

  // Assets
  property_leases: { via: [["party_id", "registrations"], ["property_id", "property"]] },
  property_valuations: { via: [["property_id", "property"]] },
  asset_documents: { via: [["property_id", "property"], ["institution_id", "institution"]] },
  institution_indicators: { via: [["institution_id", "institution"]] },

  // Fleet
  vehicle_custodians: { via: [["vehicle_id", "vehicle"], ["org_unit_id", "org_unit"], ["person_id", "person"], ["institution_id", "institution"], ["association_id", "association"]] },
  vehicle_leases: { via: [["vehicle_id", "vehicle"], ["org_unit_id", "org_unit"], ["lessor_association_id", "association"], ["lessee_association_id", "association"], ["lessee_org_unit_id", "org_unit"], ["requested_by", "user"], ["financial_entity_id", "financial_entity"]] },
  vehicle_lease_events: { via: [["lease_id", "vehicle_leases"]] },
  vehicle_lease_receipts: { via: [["lease_id", "vehicle_leases"]] },
  vehicle_valuations: { via: [["vehicle_id", "vehicle"]] },
  vehicle_positions: { via: [["vehicle_id", "vehicle"]] },
  insurance_policies: { via: [["party_id", "registrations"], ["vehicle_id", "vehicle"]] },
  insurance_payments: { via: [["policy_id", "insurance_policies"], ["created_by", "user"], ["financial_entity_id", "financial_entity"]] },
  insurance_claims: { via: [["vehicle_id", "vehicle"], ["policy_id", "insurance_policies"]] },
  claim_events: { via: [["claim_id", "insurance_claims"]] },
  driver_licences: { via: [["driver_id", "driver"]] },
  trips: { via: [["vehicle_id", "vehicle"], ["driver_id", "driver"], ["org_unit_id", "org_unit"], ["requesting_unit_id", "org_unit"], ["requested_by", "user"], ["hod_decided_by", "user"], ["decided_by", "user"], ["signed_off_by", "user"]] },
  trip_events: { via: [["trip_id", "trips"]] },
  fuel_entries: { via: [["party_id", "registrations"], ["vehicle_id", "vehicle"], ["org_unit_id", "org_unit"]] },
  service_records: { via: [["party_id", "registrations"], ["vehicle_id", "vehicle"], ["org_unit_id", "org_unit"]] },
  vehicle_compliance: { via: [["vehicle_id", "vehicle"]] },

  // Welfare
  study_programmes: { via: [["party_id", "registrations"], ["person_id", "person"], ["org_unit_id", "org_unit"]] },
  study_reports: { via: [["programme_id", "study_programmes"]] },
  medical_schemes: { via: [["party_id", "registrations"]] },
  medical_cover: { via: [["person_id", "person"], ["scheme_id", "medical_schemes"]] },
  welfare_expenses: { via: [["party_id", "registrations"], ["person_id", "person"], ["org_unit_id", "org_unit"], ["financial_entity_id", "financial_entity"], ["programme_id", "study_programmes"], ["scheme_id", "medical_schemes"]] },
  welfare_expense_events: { via: [["expense_id", "welfare_expenses"]] },

  // Registry and logs
  registrations: { system: "The registry itself" },
  registration_events: { via: [["registration_id", "registrations"]] },
  registration_sequences: { system: "Registration number counters" },
  record_changes: { system: "Change log written by the database" },
  audit_events: { system: "Hash-chained audit trail" },
  sessions: { via: [["user_id", "user"]] },
};

/** What refers to a registered record, for its trail page. Derived from TABLE_TRACE. */
/** `byRegistration`: the column holds the registration id, not the record id (outside parties can be of several kinds). */
export function linksTo(kind: Kind): { table: string; column: string; byRegistration?: boolean }[] {
  const out: { table: string; column: string; byRegistration?: boolean }[] = [];
  const party = ["org_unit", "person", "legal_entity", "institution", "association"].includes(kind);
  for (const [table, t] of Object.entries(TABLE_TRACE)) {
    if (!("via" in t) || ["sessions", "vehicle_positions", "role_assignments", "role_widgets"].includes(table)) continue;
    for (const [column, target] of t.via) {
      if (target === kind) out.push({ table, column });
      else if (party && column === "party_id" && target === "registrations") out.push({ table, column, byRegistration: true });
    }
  }
  return out;
}

/** Plain names for tables, used on trail pages and the change log. */
export const TABLE_LABEL: Record<string, string> = {
  registration_bank_accounts: "Bank accounts", bank_statements: "Bank statements", bank_statement_lines: "Bank statement lines",
  bank_matches: "Bank matches", bank_opening_items: "Outstanding at the bank", registration_partners: "Outside organisations and donors",
  org_units: "Organisational units", persons: "People", users: "User accounts", legal_entities: "Legal owners",
  financial_entities: "Financial entities", funds: "Funds", vehicles: "Vehicles", properties: "Properties",
  institutions: "Institutions", drivers: "Drivers", org_unit_relationships: "Unit relationships",
  org_unit_status_history: "Unit status changes", org_unit_financial_entities: "Unit books", appointments: "Appointments",
  councils: "Councils", council_members: "Council members", roles: "Roles", role_permissions: "Role permissions",
  role_assignments: "Role assignments", role_widgets: "Dashboard widgets", delegations: "Delegations",
  user_permission_denials: "Permission denials", tenant_settings: "Settings", tenant_profiles: "Diocese profile",
  policy_rules: "Rules & rates", integrations: "Integrations", ledger_accounts: "Ledger accounts",
  posting_mappings: "Posting mappings", accounting_periods: "Accounting periods", period_events: "Period events",
  expense_budgets: "Expense budgets", expense_requests: "Expense requests",
  invoices: "Invoices and bills", invoice_lines: "Invoice lines", invoice_payments: "Receipts and payments", invoice_payment_lines: "What payments settled",
  invoice_followups: "Debt follow-up", annual_budgets: "Yearly budgets", annual_budget_months: "Budget months",
  journals: "Journals", journal_lines: "Journal lines", collection_categories: "Collection categories",
  collection_batches: "Collection batches", collection_lines: "Collection lines", collection_batch_events: "Collection batch events",
  property_leases: "Leases", property_valuations: "Property valuations", asset_documents: "Asset documents",
  institution_indicators: "Institution indicators", vehicle_custodians: "Custody", vehicle_valuations: "Vehicle valuations",
  service_requests: "Service requests", service_request_events: "Service request history", clergy_statuses: "Clergy status",
  clergy_allowances: "Clergy allowances", clergy_deaths: "Deaths recorded", insurance_policies: "Insurance policies", insurance_payments: "Premium payments", insurance_claims: "Insurance claims", claim_events: "Claim events",
  driver_licences: "Driving licences", trips: "Trips", trip_events: "Trip events", fuel_entries: "Fuel",
  service_records: "Servicing", vehicle_compliance: "Inspections & documents", registrations: "Registrations",
  registration_events: "Registration events", sessions: "Sessions", vehicle_positions: "GPS positions",
  study_programmes: "Studies", study_reports: "Study reports", medical_schemes: "Medical schemes", medical_cover: "Medical cover",
  welfare_expenses: "Welfare expenses", welfare_expense_events: "Welfare expense events",
  associations: "Associations", vehicle_leases: "Vehicle leases", vehicle_lease_events: "Lease events", vehicle_lease_receipts: "Lease receipts",
};

export const tableLabel = (t: string) => TABLE_LABEL[t] ?? t.replace(/_/g, " ");
