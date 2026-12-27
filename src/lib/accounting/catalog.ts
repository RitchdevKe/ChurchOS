/**
 * Accounting reference lists. ASSUMPTION (decision D-07): the account types,
 * subtypes and the church chart template are demo configuration, to be
 * confirmed by each Diocese; nothing here fixes an accounting framework.
 */

export type AccountType = "asset" | "liability" | "net_assets" | "income" | "expense";

export const ACCOUNT_TYPES: Record<AccountType, { label: string; normal: "debit" | "credit"; range: number }> = {
  asset: { label: "Assets", normal: "debit", range: 1000 },
  liability: { label: "Liabilities", normal: "credit", range: 2000 },
  net_assets: { label: "Funds & net assets", normal: "credit", range: 3000 },
  income: { label: "Income", normal: "credit", range: 4000 },
  expense: { label: "Expenses", normal: "debit", range: 5000 },
};
export const TYPE_ORDER: AccountType[] = ["asset", "liability", "net_assets", "income", "expense"];

export const SUBTYPES: Record<AccountType, Record<string, string>> = {
  asset: {
    bank: "Bank", cash: "Cash on hand", mobile_money: "M-Pesa / mobile money", receivable: "Receivables",
    other_current_asset: "Other current asset", fixed_asset: "Fixed asset", other_asset: "Other asset",
  },
  liability: {
    payable: "Payables", credit_card: "Credit card", other_current_liability: "Other current liability",
    long_term_liability: "Long-term liability",
  },
  net_assets: {
    accumulated_fund: "Accumulated (general) fund", restricted_fund: "Restricted fund balance",
    opening_balance: "Opening balance equity", retained_surplus: "Retained surplus",
  },
  income: {
    offertory: "Offertory / collections", tithe: "Tithe", donation: "Donations & gifts", grant: "Grants",
    fees: "Fees", rental: "Rental income", other_income: "Other income",
  },
  expense: {
    cost_of_sales: "Cost of sales", personnel: "Personnel & clergy support", pastoral: "Pastoral & liturgy",
    administration: "Administration", utilities: "Utilities", maintenance: "Repairs & maintenance",
    depreciation: "Depreciation", transfer: "Transfers & remittances", other_expense: "Other expense",
  },
};
export const subtypeLabel = (t: string, s: string) => SUBTYPES[t as AccountType]?.[s] ?? s;

export const JOURNAL_STATUS: Record<string, { label: string; tone: "mint" | "ocean" | "amber" | "grey" }> = {
  draft: { label: "Draft", tone: "grey" }, submitted: { label: "Awaiting approval", tone: "amber" },
  posted: { label: "Posted", tone: "mint" }, discarded: { label: "Discarded", tone: "grey" },
};
export const SOURCE_LABEL: Record<string, string> = {
  manual: "Manual journal", opening_balance: "Opening balances", reversal: "Reversal", collections: "Collections",
  remittances: "Remittances", expenditure: "Expenditure", payroll: "Payroll", welfare: "Welfare", fleet_leasing: "Fleet leasing",
  receivables: "Invoices & receipts", payables: "Bills & payments", fleet_insurance: "Vehicle insurance",
};

/** Signed balance on the account's normal side (positive = normal). */
export const normalBalance = (type: AccountType, debit: bigint, credit: bigint) =>
  ACCOUNT_TYPES[type].normal === "debit" ? debit - credit : credit - debit;

export const money = (minor: string | bigint | null | undefined, { blankZero = false } = {}) => {
  if (minor == null || minor === "") return "-";
  const v = BigInt(minor);
  if (blankZero && v === 0n) return "";
  const neg = v < 0n;
  const a = neg ? -v : v;
  const s = `${(a / 100n).toLocaleString("en-KE")}.${String(a % 100n).padStart(2, "0")}`;
  return neg ? `(${s})` : s;
};

/**
 * Standard church chart (demo template). Codes leave gaps so a Diocese can
 * insert its own accounts. Headers group; only detail accounts take entries.
 */
export type TemplateAccount = { code: string; name: string; type: AccountType; subtype: string; header?: boolean; parent?: string };
export const CHURCH_CHART: TemplateAccount[] = [
  { code: "1000", name: "Current assets", type: "asset", subtype: "other_current_asset", header: true },
  { code: "1010", name: "Cash on hand", type: "asset", subtype: "cash", parent: "1000" },
  { code: "1020", name: "Main bank account", type: "asset", subtype: "bank", parent: "1000" },
  { code: "1030", name: "M-Pesa paybill", type: "asset", subtype: "mobile_money", parent: "1000" },
  { code: "1100", name: "Amounts due from parishes / diocese", type: "asset", subtype: "receivable", parent: "1000" },
  { code: "1110", name: "Accounts receivable", type: "asset", subtype: "receivable", parent: "1000" },
  { code: "1200", name: "Fixed assets", type: "asset", subtype: "fixed_asset", header: true },
  { code: "1210", name: "Land", type: "asset", subtype: "fixed_asset", parent: "1200" },
  { code: "1220", name: "Buildings", type: "asset", subtype: "fixed_asset", parent: "1200" },
  { code: "1230", name: "Motor vehicles", type: "asset", subtype: "fixed_asset", parent: "1200" },
  { code: "1240", name: "Furniture & equipment", type: "asset", subtype: "fixed_asset", parent: "1200" },
  { code: "2000", name: "Liabilities", type: "liability", subtype: "other_current_liability", header: true },
  { code: "2010", name: "Accounts payable", type: "liability", subtype: "payable", parent: "2000" },
  { code: "2020", name: "Remittances due to diocese", type: "liability", subtype: "other_current_liability", parent: "2000" },
  { code: "2030", name: "Peter's Pence held for remittance", type: "liability", subtype: "other_current_liability", parent: "2000" },
  { code: "2040", name: "Statutory deductions payable", type: "liability", subtype: "other_current_liability", parent: "2000" },
  { code: "2050", name: "Association money held", type: "liability", subtype: "other_current_liability", parent: "2000" },
  { code: "3000", name: "Funds", type: "net_assets", subtype: "accumulated_fund", header: true },
  { code: "3010", name: "General (unrestricted) fund", type: "net_assets", subtype: "accumulated_fund", parent: "3000" },
  { code: "3020", name: "Restricted funds", type: "net_assets", subtype: "restricted_fund", parent: "3000" },
  { code: "3900", name: "Opening balance equity", type: "net_assets", subtype: "opening_balance", parent: "3000" },
  { code: "4000", name: "Income", type: "income", subtype: "other_income", header: true },
  { code: "4010", name: "Sunday offertory", type: "income", subtype: "offertory", parent: "4000" },
  { code: "4020", name: "Tithe", type: "income", subtype: "tithe", parent: "4000" },
  { code: "4030", name: "Thanksgiving", type: "income", subtype: "offertory", parent: "4000" },
  { code: "4040", name: "Donations & gifts", type: "income", subtype: "donation", parent: "4000" },
  { code: "4050", name: "Development / building fund contributions", type: "income", subtype: "donation", parent: "4000" },
  { code: "4060", name: "Rental income", type: "income", subtype: "rental", parent: "4000" },
  { code: "4065", name: "Vehicle hire income", type: "income", subtype: "rental", parent: "4000" },
  { code: "4090", name: "Other income", type: "income", subtype: "other_income", parent: "4000" },
  { code: "5000", name: "Expenses", type: "expense", subtype: "other_expense", header: true },
  { code: "5010", name: "Clergy support & stipends", type: "expense", subtype: "personnel", parent: "5000" },
  { code: "5020", name: "Staff salaries", type: "expense", subtype: "personnel", parent: "5000" },
  { code: "5030", name: "Liturgy & pastoral programmes", type: "expense", subtype: "pastoral", parent: "5000" },
  { code: "5040", name: "Office & administration", type: "expense", subtype: "administration", parent: "5000" },
  { code: "5050", name: "Electricity & water", type: "expense", subtype: "utilities", parent: "5000" },
  { code: "5060", name: "Repairs & maintenance", type: "expense", subtype: "maintenance", parent: "5000" },
  { code: "5070", name: "Fuel & motor vehicle running", type: "expense", subtype: "other_expense", parent: "5000" },
  { code: "5080", name: "Diocesan assessment", type: "expense", subtype: "transfer", parent: "5000" },
  { code: "5090", name: "Bank charges", type: "expense", subtype: "administration", parent: "5000" },
  { code: "5095", name: "Bad debts written off", type: "expense", subtype: "administration", parent: "5000" },
  { code: "5100", name: "Vehicle insurance", type: "expense", subtype: "other_expense", parent: "5000" },
  { code: "5110", name: "Clergy education & formation", type: "expense", subtype: "personnel", parent: "5000" },
  { code: "5120", name: "Clergy medical care & insurance", type: "expense", subtype: "personnel", parent: "5000" },
];
