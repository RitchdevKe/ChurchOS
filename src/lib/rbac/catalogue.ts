/**
 * Permission and role catalogue (blueprint §6.1, §6.2).
 *
 * Permission code = module.resource.action. Actions are the blueprint's
 * distinct verbs: creating, verifying, approving, posting and paying are
 * separate permissions so they can go to different people (maker-checker).
 *
 * ASSUMPTION (decision D-08): role -> permission sets below are sensible
 * demo defaults. Each Diocese must validate them; tenants can edit roles.
 */

export const ACTIONS = [
  "view", "create", "edit_draft", "submit", "verify", "approve", "reject",
  "post", "pay", "reverse", "export", "configure", "administer",
] as const;
export type Action = (typeof ACTIONS)[number];

type PermDef = { code: string; description: string; sensitive?: boolean };

function p(code: string, description: string, sensitive = false): PermDef {
  return { code, description, sensitive };
}

export const PERMISSIONS: PermDef[] = [
  p("dashboard.dashboard.view", "See the dashboard for authorised scope"),

  p("registration.org_unit.view", "View organisation registry"),
  p("registration.org_unit.create", "Register deaneries, parishes, outstations and other units"),
  p("registration.org_unit.edit_draft", "Edit org unit details"),
  p("registration.org_transfer.approve", "Transfer a unit to a new parent (effective-dated)"),
  p("registration.governance.view", "View appointments and councils"),
  p("registration.governance.create", "Record appointments, councils and members"),
  p("registration.person.view", "View personnel registry", true),
  p("registration.person.create", "Register people", true),
  p("registration.legal_entity.view", "View legal / canonical owners"),
  p("registration.legal_entity.create", "Register legal / canonical owners"),
  p("registration.financial_entity.view", "View financial entities"),
  p("registration.financial_entity.create", "Register financial entities"),
  p("registration.bank_account.view", "View registered bank accounts"),
  p("registration.bank_account.create", "Register bank accounts"),
  p("registration.partner.view", "View outside organisations and donors"),
  p("registration.partner.create", "Register outside organisations and donors"),
  p("registration.fund.view", "View fund registry"),
  p("registration.fund.create", "Register funds and their restrictions"),
  p("registration.user.view", "View user accounts"),
  p("registration.user.create", "Invite users"),
  p("registration.registry.view", "View registered records, their owners and their change history"),
  p("registration.association.view", "View associations (CMA, CWA, PMC, YASA, youth...)"),
  p("registration.association.create", "Register associations and update their details"),
  p("registration.registry.approve", "Change the owning unit or steward of a registered record (with a reason)"),

  p("finance.collection.view", "View collection batches"),
  p("finance.collection.create", "Create collection batches"),
  p("finance.collection.edit_draft", "Edit draft collection batches"),
  p("finance.collection.submit", "Submit collection batches"),
  p("finance.collection.verify", "Verify collection batches"),
  p("finance.collection.reject", "Reject / return collection batches"),
  p("finance.collection.post", "Post verified collections to accounting"),
  p("finance.collection.export", "Export collection data"),
  p("finance.collection.configure", "Maintain collection categories"),
  p("finance.allocation_rule.view", "View allocation rules"),
  p("finance.allocation_rule.configure", "Draft allocation rule versions"),
  p("finance.allocation_rule.approve", "Approve allocation rule versions"),
  p("finance.remittance.view", "View remittances"),
  p("finance.remittance.create", "Prepare remittances"),
  p("finance.remittance.approve", "Approve remittance payment"),
  p("finance.remittance.pay", "Record remittance payment"),
  p("finance.remittance.verify", "Confirm remittance receipt"),
  p("finance.receivable.view", "View invoices, receipts and what customers owe"),
  p("finance.receivable.create", "Prepare invoices, record debt follow-up and ask to write off a debt"),
  p("finance.receivable.approve", "Approve invoices and write-offs, and void them (not your own)"),
  p("finance.receipt.create", "Record money received from customers"),
  p("finance.payable.view", "View bills, payments and what is owed to suppliers"),
  p("finance.payable.create", "Enter bills and ask for them to be paid"),
  p("finance.payable.verify", "First approval: approve bills (not your own)"),
  p("finance.payable.approve", "Second approval: approve payments (not bills you entered or approved)"),
  p("finance.payable.pay", "Record that an approved payment was made"),
  p("finance.budget.view", "View budgets"),
  p("finance.budget.create", "Prepare budgets"),
  p("finance.budget.approve", "Approve budgets"),

  p("expenditure.request.view", "View expense requests"),
  p("expenditure.request.create", "Create expense requests"),
  p("expenditure.request.approve", "Approve expense requests"),

  p("accounting.journal.view", "View journals and ledgers"),
  p("accounting.journal.create", "Prepare manual journals"),
  p("accounting.journal.approve", "Approve manual journals"),
  p("accounting.journal.post", "Post journals"),
  p("accounting.journal.export", "Export posted journals for QuickBooks"),
  p("accounting.journal.reverse", "Reverse posted journals"),
  p("accounting.period.view", "View financial periods"),
  p("accounting.period.configure", "Open and close periods"),
  p("accounting.period.administer", "Reopen a closed period (with a reason)"),
  p("accounting.bank_statement.view", "View bank statements and what they match in the books", true),
  p("accounting.bank_statement.create", "Load bank statements and match them to the books"),
  p("accounting.bank_statement.approve", "Sign off bank statements (not ones you loaded or prepared)"),
  p("accounting.account.configure", "Maintain the chart of accounts and import from QuickBooks"),

  p("operations.asset.view", "View assets and properties"),
  p("assets.register.view", "View property and institution registers"),
  p("assets.property.create", "Register and update properties and record valuations"),
  p("assets.lease.create", "Record leases and tenancies"),
  p("assets.institution.create", "Register and update schools, health facilities and other institutions"),
  p("assets.compliance.create", "Record title evidence, licences and compliance documents"),
  p("assets.indicator.create", "Record aggregate institution indicators"),
  p("fleet.vehicle.view", "View the fleet register and vehicle details"),
  p("fleet.vehicle.create", "Register vehicles and update vehicle details"),
  p("fleet.custody.create", "Transfer a vehicle's custody (unit and person)"),
  p("fleet.valuation.create", "Record vehicle valuations"),
  // Live location reveals where a named custodian is: personal data, so not in blanket view sets.
  p("fleet.tracking.view", "View live vehicle locations and position history", true),
  p("fleet.tracking.configure", "Link tracking devices to vehicles"),
  p("fleet.insurance.view", "View insurance policies, renewals and claims"),
  p("fleet.insurance.create", "Record insurance policies and renewals"),
  p("fleet.insurance.configure", "Draft premium rate versions"),
  p("fleet.insurance.approve", "Approve or reject premium rate versions (not your own)"),
  p("fleet.claim.create", "Report insurance claims and record their progress"),
  p("fleet.claim.approve", "Accept an insurer's settlement offer (not the reporter)"),
  p("fleet.trip.view", "View trip requests and the trip log"),
  p("fleet.trip.create", "Request a vehicle for your unit"),
  p("fleet.trip.verify", "First approval of vehicle requests, as head of the requesting department (not your own)"),
  p("fleet.trip.approve", "Final approval of vehicle requests, as the transport office (not your own)"),
  p("fleet.trip.post", "Start and complete trips (odometer readings)"),
  p("fleet.driver.view", "View drivers and their licences"),
  p("fleet.driver.create", "Register drivers and record licences"),
  p("fleet.upkeep.view", "View fuel, servicing and inspection records"),
  p("fleet.fuel.create", "Record fuel"),
  p("fleet.service.create", "Record servicing and repairs, and set service intervals"),
  p("fleet.compliance.create", "Record inspections, speed governors and permits"),
  p("fleet.lease.view", "View vehicle leases and hire-outs"),
  p("fleet.lease.create", "Request vehicle leases to or by associations"),
  p("fleet.lease.approve", "Approve or reject vehicle leases (not your own)"),
  p("fleet.lease.post", "Hand over and take back leased vehicles (odometer, condition, charges)"),
  p("fleet.lease_receipt.create", "Record money received or refunded for vehicle leases"),
  p("welfare.study.view", "View priests and seminarians in studies, their sponsors and reports", true),
  p("welfare.study.create", "Record study programmes, sponsors and reports", true),
  p("welfare.expense.create", "Request welfare expenses (fees, upkeep, travel, medical bills)", true),
  p("welfare.expense.approve", "Approve or reject welfare expenses within your approval limit (not your own)", true),
  p("welfare.expense.pay", "Record payment of approved welfare expenses (not ones you requested or approved)", true),
  p("welfare.health.view", "View medical schemes, cover and medical bills", true),
  p("welfare.health.create", "Record medical schemes and cover", true),
  p("requests.service.create", "Ask a department for a service and follow your own requests"),
  p("requests.service.submit", "Work on service requests assigned to you: notes and appraisal"),
  p("requests.service.view", "See every service request sent to your department", true),
  p("requests.service.approve", "Assign, refer and decide service requests (not your own, nor ones you appraised)", true),
  p("welfare.clergy.view", "See priests' status and monthly allowances", true),
  p("welfare.clergy.create", "Record priests' status, request allowances and report a death", true),
  p("welfare.clergy.approve", "Approve allowances and confirm a reported death (not your own entries)", true),
  p("welfare.clergy.export", "Export the monthly allowance list for HR and payroll", true),

  p("hr_payroll.personnel.view", "View HR & payroll", true),
  p("communications.message.view", "View communications"),
  p("reports.report.view", "Run reports within scope"),
  p("reports.report.export", "Export reports", true),

  p("settings.general.view", "View tenant settings"),
  p("settings.general.configure", "Change tenant settings"),
  p("settings.access.view", "View roles and assignments"),
  p("settings.access.administer", "Assign roles, scopes and delegations"),
  p("settings.audit.view", "View audit trail", true),
  p("settings.audit.export", "Export audit trail", true),
  p("settings.integration.view", "View integrations"),
  p("settings.integration.configure", "Configure integrations"),
  p("settings.policy.view", "View approval thresholds, statutory rates and numbering"),
  p("settings.policy.configure", "Draft new policy rule versions"),
  p("settings.policy.approve", "Approve or reject policy rule versions (not your own)"),
];

const ALL_VIEW = PERMISSIONS.filter((x) => x.code.endsWith(".view") && !x.sensitive).map((x) => x.code);
const ALL = (prefix: string) => PERMISSIONS.filter((x) => x.code.startsWith(prefix)).map((x) => x.code);

export type RoleDef = {
  code: string;
  name: string;
  description: string;
  requiresMfa: boolean;
  permissions: string[];
};

export const ROLES: RoleDef[] = [
  {
    code: "bishop", name: "Bishop / Ordinary",
    description: "Diocesan oversight and reserved approvals as configured by applicable norms.",
    requiresMfa: true,
    permissions: ["finance.payable.approve", "welfare.clergy.view", "welfare.clergy.approve",
      ...ALL_VIEW, "finance.allocation_rule.approve", "finance.budget.approve",
      "expenditure.request.approve", "registration.org_transfer.approve", "settings.policy.approve",
      // Approves welfare expenses above the Financial Administrator's limit.
      "welfare.study.view", "welfare.health.view", "welfare.expense.approve"],
  },
  {
    code: "vicar_general", name: "Vicar General / delegated authority",
    description: "Delegated diocesan governance and approvals within documented authority.",
    requiresMfa: true,
    permissions: ["finance.payable.approve", "requests.service.create", "requests.service.submit", "requests.service.view", "requests.service.approve", "welfare.clergy.view", "welfare.clergy.create", "welfare.clergy.approve", "welfare.clergy.export",
      ...ALL_VIEW, "expenditure.request.approve", "fleet.trip.create", "fleet.trip.verify", "welfare.study.view"],
  },
  {
    code: "diocesan_financial_administrator", name: "Diocesan Financial Administrator",
    description: "Diocesan finance oversight; parish visibility; approvals only within delegated powers.",
    requiresMfa: true,
    // Visibility over parishes does NOT include verifying parish collections.
    permissions: ["registration.partner.create", "finance.receivable.approve", "finance.payable.verify", "finance.payable.approve", "accounting.journal.export", "requests.service.create", "requests.service.submit", "requests.service.view", "requests.service.approve", "welfare.clergy.view", "welfare.clergy.export",
      ...ALL_VIEW, "finance.allocation_rule.configure", "finance.remittance.verify",
      "finance.budget.create", "finance.collection.export", "finance.collection.configure", "reports.report.export",
      "expenditure.request.create", "settings.policy.approve",
      "fleet.insurance.approve", "fleet.claim.approve",
      // Oversees association vehicles; approves diocesan leases (not ones they requested).
      "fleet.lease.approve",
      // Checker for diocesan manual journals; reopening a closed period is elevated.
      "accounting.journal.approve", "accounting.period.administer", "accounting.bank_statement.view", "accounting.bank_statement.approve",
      // Oversees priests' and seminarians' studies, sponsors and health cover; approves welfare expenses within the limit.
      "welfare.study.view", "welfare.health.view", "welfare.expense.create", "welfare.expense.approve"],
  },
  {
    code: "diocesan_accountant", name: "Diocesan Accountant",
    description: "Diocesan ledger, journals, reconciliations, periods and statements.",
    requiresMfa: true,
    permissions: ["registration.partner.view", "registration.partner.create", "finance.receivable.view", "finance.receivable.create", "finance.receipt.create", "finance.payable.view", "finance.payable.create", "finance.payable.pay", "finance.budget.view", "requests.service.create", "requests.service.submit",
      "dashboard.dashboard.view", ...ALL("accounting.").filter((c) => c !== "accounting.period.administer"), "registration.financial_entity.view",
      "registration.fund.view", "finance.remittance.view", "finance.collection.view", "reports.report.view",
      "reports.report.export",
      // Records payment of approved welfare expenses (a third person after the requester and approver).
      "welfare.study.view", "welfare.health.view", "welfare.expense.pay",
      // Sees leases so closed ones can be posted to the books.
      "fleet.lease.view"],
  },
  {
    code: "finance_council_member", name: "Diocesan Finance Council member",
    description: "Read/review access to budgets, statements and decision papers.",
    requiresMfa: false,
    permissions: ["dashboard.dashboard.view", "finance.budget.view", "reports.report.view",
      "accounting.journal.view", "registration.fund.view"],
  },
  {
    code: "parish_priest", name: "Parish Priest",
    description: "Parish oversight and parish-level approvals.",
    requiresMfa: true,
    permissions: ["finance.receivable.view", "finance.receivable.approve", "finance.payable.view", "finance.payable.verify", "finance.payable.approve", "requests.service.create",
      "dashboard.dashboard.view", "registration.org_unit.view", "registration.governance.view",
      "registration.fund.view", "registration.financial_entity.view", "finance.collection.view",
      "finance.remittance.view", "finance.remittance.approve", "finance.budget.view", "finance.budget.approve",
      "expenditure.request.view", "expenditure.request.approve", "accounting.journal.view", "accounting.journal.approve",
      "accounting.period.view", "accounting.bank_statement.view", "accounting.bank_statement.approve", "reports.report.view",
      "fleet.vehicle.view", "fleet.insurance.view", "fleet.claim.create", "assets.register.view",
      // First approval of the parish's vehicle requests (not their own); the transport office approves last.
      "fleet.trip.view", "fleet.trip.create", "fleet.trip.verify", "fleet.driver.view", "fleet.upkeep.view",
      // Sees the parish's registered records and people (steward of most of them).
      "registration.registry.view", "registration.person.view",
      // Approves leases of parish vehicles and of the parish associations' vehicles.
      "registration.association.view", "fleet.lease.view", "fleet.lease.approve"],
  },
  {
    code: "parish_financial_administrator", name: "Parish Financial Administrator",
    description: "Parish collections, budgets, remittances, expenditure and accounting workflows.",
    requiresMfa: true,
    permissions: ["registration.partner.view", "registration.partner.create", "finance.receivable.view", "finance.receivable.create", "finance.receivable.approve", "finance.receipt.create", "finance.payable.view", "finance.payable.create", "finance.payable.verify", "finance.payable.pay", "requests.service.create",
      "dashboard.dashboard.view", "registration.org_unit.view", "registration.fund.view",
      "registration.financial_entity.view", "finance.collection.view", "finance.collection.create", "finance.collection.edit_draft",
      "finance.collection.submit", "finance.collection.verify", "accounting.journal.view", "accounting.bank_statement.view", "accounting.bank_statement.approve",
      "finance.collection.reject", "finance.collection.post", "finance.collection.export",
      "finance.allocation_rule.view", "finance.remittance.view", "finance.remittance.create",
      "finance.remittance.pay", "finance.budget.view", "finance.budget.create",
      "expenditure.request.view", "expenditure.request.create", "reports.report.view", "assets.register.view",
      "registration.registry.view",
      // Oversight of association vehicles in the parish; records lease money received.
      "registration.association.view", "fleet.lease.view", "fleet.lease_receipt.create",
      // Oversight of the parish's vehicles, including those held by institutions reporting to the parish (read only, no live locations).
      "fleet.vehicle.view", "fleet.insurance.view"],
  },
  {
    code: "parish_accountant", name: "Parish Accountant",
    description: "Parish books, journals, reconciliations and reports.",
    requiresMfa: true,
    permissions: ["registration.partner.view", "registration.partner.create", "finance.receivable.view", "finance.receivable.create", "finance.receipt.create", "finance.payable.view", "finance.payable.create", "finance.payable.pay", "finance.budget.view", "accounting.journal.export", "requests.service.create",
      "dashboard.dashboard.view", "accounting.journal.view", "accounting.journal.create",
      "accounting.journal.post", "accounting.journal.reverse", "accounting.period.view", "accounting.period.configure", "accounting.account.configure", "accounting.bank_statement.view", "accounting.bank_statement.create",
      "finance.collection.view", "registration.fund.view", "reports.report.view",
      // Sees the parish's leases so closed ones can be posted to the books.
      "fleet.lease.view"],
  },
  {
    code: "outstation_collection_officer", name: "Outstation Collection Officer",
    description: "Create and submit collection batches for assigned outstation(s); no expenditure access.",
    requiresMfa: false,
    permissions: ["dashboard.dashboard.view", "finance.collection.view", "finance.collection.create",
      "finance.collection.edit_draft", "finance.collection.submit"],
  },
  {
    code: "parish_fleet_officer", name: "Parish Fleet / Operations Officer",
    description: "Day-to-day use of the parish's vehicles: trips, drivers, fuel, servicing, inspections, tracking and claims.",
    // Live location of named people is sensitive personal data: MFA required.
    requiresMfa: true,
    permissions: ["registration.partner.view", "registration.partner.create", "requests.service.create",
      "dashboard.dashboard.view", "operations.asset.view", "fleet.vehicle.view", "fleet.tracking.view",
      "fleet.insurance.view", "fleet.claim.create", "fleet.trip.view", "fleet.trip.create", "fleet.trip.post", "fleet.driver.view",
      // The parish's transport office: final approval, never of their own request.
      "fleet.trip.approve",
      "fleet.driver.create", "fleet.upkeep.view", "fleet.fuel.create", "fleet.service.create", "fleet.compliance.create",
      // Registers drivers and custodians as people first (register once).
      "registration.registry.view", "registration.person.view", "registration.person.create",
      // Parish associations, their vehicles and leases (approved by the parish priest).
      "registration.association.view", "registration.association.create", "fleet.lease.view", "fleet.lease.create", "fleet.lease.post",
      "fleet.lease_receipt.create"],
  },
  {
    code: "diocesan_fleet_officer", name: "Diocesan Fleet / Asset Officer",
    description: "Diocesan-controlled acquisition, insurance, disposal and portfolio oversight.",
    requiresMfa: true,
    // Diocese controls the register, acquisition, custody, insurance and disposal (blueprint fleet split).
    // Accepting a claim settlement is left to finance (maker-checker).
    permissions: ["registration.partner.view", "registration.partner.create", "requests.service.create", "requests.service.submit",
      "dashboard.dashboard.view", "operations.asset.view", "registration.legal_entity.view",
      "registration.org_unit.view", "assets.register.view", "assets.property.create", "assets.lease.create",
      "assets.institution.create", "assets.compliance.create", "assets.indicator.create", "fleet.vehicle.view", "fleet.vehicle.create", "fleet.custody.create",
      "fleet.valuation.create", "fleet.tracking.view", "fleet.tracking.configure", "fleet.insurance.view",
      "fleet.insurance.create", "fleet.insurance.configure", "fleet.claim.create", "fleet.trip.view", "fleet.trip.create",
      "fleet.trip.approve", "fleet.trip.post", "fleet.driver.view", "fleet.driver.create", "fleet.upkeep.view", "fleet.fuel.create",
      "fleet.service.create", "fleet.compliance.create", "registration.registry.view", "registration.person.view", "registration.person.create",
      // Diocesan associations, their vehicles and leases (approved by the Financial Administrator).
      "registration.association.view", "registration.association.create", "fleet.lease.view", "fleet.lease.create", "fleet.lease.post",
      "fleet.lease_receipt.create"],
  },
  {
    code: "hr_payroll_officer", name: "HR / Payroll Officer",
    description: "Personnel and payroll limited to assigned employer/entity.",
    requiresMfa: true,
    permissions: ["requests.service.create", "requests.service.submit", "welfare.clergy.view", "welfare.clergy.export",
      "dashboard.dashboard.view", "hr_payroll.personnel.view", "registration.person.view",
      "registration.person.create", "registration.registry.view"],
  },
  {
    code: "clergy_welfare_officer", name: "Clergy Welfare Officer",
    description: "Keeps the education and health records of priests and seminarians and requests their welfare expenses. Does not approve or pay.",
    requiresMfa: true,
    permissions: ["registration.partner.view", "registration.partner.create", "requests.service.create", "requests.service.submit", "welfare.clergy.view", "welfare.clergy.create", "welfare.clergy.export",
      "dashboard.dashboard.view", "welfare.study.view", "welfare.study.create", "welfare.expense.create",
      "welfare.health.view", "welfare.health.create", "registration.person.view", "registration.person.create", "registration.registry.view"],
  },
  {
    code: "institution_administrator", name: "Institution Administrator",
    description: "Operational data for the assigned institution.",
    requiresMfa: false,
    // Scoped to the institution's reporting unit; aggregate indicators only.
    permissions: ["requests.service.create",
      "dashboard.dashboard.view", "operations.asset.view", "assets.register.view", "assets.compliance.create",
      "assets.indicator.create"],
  },
  {
    code: "head_of_department", name: "Head of Department (HOD)",
    description: "First approval of the department's requests.",
    requiresMfa: true,
    permissions: ["requests.service.create", "requests.service.submit", "requests.service.view", "requests.service.approve",
      "dashboard.dashboard.view", "fleet.trip.view", "fleet.trip.create", "fleet.trip.verify", "fleet.vehicle.view"],
  },
  {
    code: "assistant_manager", name: "Assistant Manager",
    description: "Oversight of diocesan operations and first approval of requests. No financial approvals.",
    requiresMfa: true,
    // ASSUMPTION: the Diocese has still to define this office's powers.
    permissions: ["requests.service.create", "requests.service.submit", "requests.service.view", "requests.service.approve",
      "dashboard.dashboard.view", "registration.org_unit.view", "fleet.vehicle.view", "fleet.insurance.view",
      "fleet.trip.view", "fleet.trip.create", "fleet.trip.verify", "fleet.driver.view", "fleet.upkeep.view",
      "finance.budget.view", "expenditure.request.view"],
  },
  {
    code: "secretariat_officer", name: "Secretariat Officer",
    description: "Runs the secretariat's day-to-day requests and sees the people and vehicles registers.",
    requiresMfa: true,
    permissions: ["requests.service.create", "requests.service.submit", "requests.service.view",
      "dashboard.dashboard.view", "registration.org_unit.view", "registration.person.view", "fleet.vehicle.view",
      "fleet.trip.view", "fleet.trip.create"],
  },
  {
    code: "priest", name: "Priest",
    description: "A priest in a parish, presbytery or office: requests vehicles and follows their own requests.",
    requiresMfa: false,
    permissions: ["requests.service.create",
      "dashboard.dashboard.view", "fleet.trip.create"],
  },
  {
    code: "department_staff", name: "Department staff (initiator)",
    description: "Starts requests for their department. Approves nothing.",
    requiresMfa: false,
    permissions: ["requests.service.create", "requests.service.submit",
      "dashboard.dashboard.view", "fleet.trip.create"],
  },
  {
    code: "auditor", name: "Internal / External Auditor",
    description: "Time-bound read-only evidence review with full access logging.",
    requiresMfa: true,
    permissions: ["requests.service.view", "welfare.clergy.view",
      ...ALL_VIEW, "accounting.bank_statement.view", "settings.audit.view", "settings.audit.export", "reports.report.export", "welfare.study.view", "welfare.health.view"],
  },
  {
    code: "super_administrator", name: "Diocesan Super Administrator",
    description: "Every permission in the diocese, including live tracking and personal data. Maker-checker rules still apply: nobody approves their own records.",
    requiresMfa: true,
    // Holds every permission; the migrator re-grants new permissions to this role on every run.
    permissions: PERMISSIONS.map((x) => x.code),
  },
  {
    code: "tenant_administrator", name: "Diocesan System Administrator",
    description: "Configures the tenant, registers structure and manages access. No financial approvals.",
    requiresMfa: true,
    // Drafts policy rules but never approves them (segregation of duties).
    permissions: ["dashboard.dashboard.view", ...ALL("settings.").filter((c) => !c.endsWith(".approve")), ...ALL("registration.")
      .filter((c) => !c.startsWith("registration.person")), "assets.register.view",
      // View-only Fleet (register and insurance). Live locations stay with fleet roles.
      "fleet.vehicle.view", "fleet.insurance.view"],
  },
];

export function permissionAction(code: string): Action {
  return code.split(".")[2] as Action;
}
