/** Church offices an appointment can be to (matches the appointments.office check). */
export const OFFICES = ["bishop", "vicar_general", "episcopal_vicar", "chancellor", "financial_administrator", "dean", "parish_priest",
  "parish_administrator", "assistant_priest", "parish_financial_administrator", "other"] as const;

/** Offices with one holder at a time in a unit (matches the appointments_single_holder database rule). */
export const SINGLE_HOLDER = new Set(["bishop", "chancellor", "financial_administrator", "dean", "parish_priest", "parish_administrator", "parish_financial_administrator"]);

export const COUNCIL_KINDS = ["diocesan_finance_council", "parish_finance_council", "presbyteral_council", "college_of_consultors", "other"] as const;

export const officeLabel = (o: string) => o.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
