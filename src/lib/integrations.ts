/**
 * Integration catalogue (blueprint §11). Only NON-secret settings are
 * listed: credentials are referenced by a secrets-manager path.
 */
export type FieldDef = {
  key: string; label: string; type: "text" | "email" | "url" | "number" | "select";
  placeholder?: string; options?: { value: string; label: string }[]; pattern?: string; hint?: string;
};
export type IntegrationDef = {
  kind: "mpesa" | "bank_feed" | "sms" | "email" | "whatsapp" | "vehicle_tracking";
  label: string; category: "payments" | "messaging" | "tracking"; description: string; fields: FieldDef[]; secretsHint: string;
};

export const TRACKING_CREDENTIAL_REF = /^env:\/\/([A-Z0-9_]{3,64})$/;

export const INTEGRATIONS: IntegrationDef[] = [
  {
    kind: "mpesa", label: "M-Pesa (Daraja)", category: "payments",
    description: "Paybill or Till collections with reference matching, idempotent callbacks, reversals and an exception queue.",
    secretsHint: "Consumer key, consumer secret and passkey",
    fields: [
      { key: "shortcode_type", label: "Shortcode type", type: "select", options: [{ value: "paybill", label: "Paybill" }, { value: "till", label: "Till (Buy Goods)" }] },
      { key: "shortcode", label: "Shortcode", type: "text", pattern: "^[0-9]{5,7}$", placeholder: "e.g. 123456" },
      { key: "account_reference_format", label: "Account reference format", type: "text", placeholder: "e.g. {UNIT_CODE}-{CATEGORY}", hint: "How payers identify the parish, outstation and collection category." },
      { key: "callback_url", label: "Callback URL", type: "url", placeholder: "https://..." },
    ],
  },
  {
    kind: "bank_feed", label: "Bank statement import", category: "payments",
    description: "Import statements to reconcile bank accounts per financial entity.",
    secretsHint: "Bank API credentials or SFTP keys, if the bank offers a feed",
    fields: [
      { key: "bank_name", label: "Bank", type: "text", placeholder: "e.g. Equity Bank" },
      { key: "import_format", label: "File format", type: "select", options: [{ value: "csv", label: "CSV" }, { value: "mt940", label: "MT940" }, { value: "camt053", label: "CAMT.053" }] },
      { key: "schedule", label: "Import schedule", type: "select", options: [{ value: "manual", label: "Manual upload" }, { value: "daily", label: "Daily" }] },
    ],
  },
  {
    kind: "sms", label: "SMS", category: "messaging",
    description: "Notices and receipts by SMS, respecting communication consent and opt-outs.",
    secretsHint: "Provider API key",
    fields: [
      { key: "provider", label: "Provider", type: "text", placeholder: "e.g. Africa's Talking" },
      { key: "sender_id", label: "Sender ID", type: "text", pattern: "^[A-Za-z0-9 ]{3,11}$", placeholder: "e.g. DIOCESE" },
    ],
  },
  {
    kind: "email", label: "Email", category: "messaging",
    description: "Outgoing email for notifications, statements and receipts.",
    secretsHint: "SMTP password or provider API key",
    fields: [
      { key: "sender_email", label: "Sender email", type: "email", placeholder: "notifications@..." },
      { key: "reply_to", label: "Reply-to email", type: "email", placeholder: "finance@..." },
      { key: "smtp_host", label: "SMTP host", type: "text", placeholder: "smtp.example.com" },
      { key: "smtp_port", label: "SMTP port", type: "number", placeholder: "587" },
    ],
  },
  {
    kind: "whatsapp", label: "WhatsApp Business", category: "messaging",
    description: "Approved message templates to people who have opted in.",
    secretsHint: "WhatsApp Business API access token",
    fields: [
      { key: "business_phone", label: "Business phone number", type: "text", pattern: "^\+?[0-9 ]{9,15}$", placeholder: "+254 ..." },
      { key: "business_account_id", label: "Business account ID", type: "text" },
    ],
  },
  {
    kind: "vehicle_tracking", label: "Vehicle tracking", category: "tracking",
    description: "GPS positions pushed by the tracking provider to POST /api/fleet/positions, matched to vehicles by device ID. Shown on the Fleet live map.",
    secretsHint: "The inbound key the provider sends as a Bearer token (this build resolves env://NAME references)",
    fields: [
      { key: "provider", label: "Provider", type: "text", placeholder: "e.g. your tracking company" },
      { key: "expected_interval_minutes", label: "Expected reporting interval (minutes)", type: "number", pattern: "^[0-9]{1,4}$", placeholder: "5",
        hint: "Vehicles silent for much longer are flagged offline." },
      { key: "position_retention_days", label: "Keep positions for (days)", type: "number", pattern: "^[0-9]{1,4}$", placeholder: "180",
        hint: "Location reveals where a named custodian has been: keep only as long as needed (Data Protection Act)." },
    ],
  },
];

export const STATUS_LABELS: Record<string, string> = {
  not_configured: "Not configured", configured: "Configured", active: "Active", paused: "Paused", error: "Error",
};
