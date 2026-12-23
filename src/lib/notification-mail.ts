import "server-only";
import { after } from "next/server";
import { withTenant } from "@/lib/db";

/**
 * Emails for notifications, sent through Resend after the change is saved, so a slow or failed
 * email never delays or undoes an approval. Without a sender configured, the in-app
 * notification still appears and the row records that no email was sent.
 *
 * The email says only that something is waiting and links to it: names, destinations and reasons
 * stay inside Church OS.
 */
function mailer() {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.NOTIFY_FROM || process.env.AUTH_RECOVERY_FROM;
  const origin = process.env.APP_ORIGIN || process.env.AUTH_RECOVERY_ORIGIN;
  return key && from && origin ? { key, from, origin } : null;
}

export function emailNotices(tenantId: string, ids: string[]) {
  if (!ids.length) return;
  after(() => deliver(tenantId, ids).catch((e) => console.error("Notification email failed:", e instanceof Error ? e.message : e)));
}

async function deliver(tenantId: string, ids: string[]) {
  // Rows exist only if the change was saved.
  const rows = await withTenant({ tenantId }, (tx) => tx<{ id: string; title: string; href: string; email: string }[]>`
    SELECT n.id, n.title, n.href, u.email FROM notifications n JOIN users u ON u.id = n.user_id
     WHERE n.id = ANY(${ids}::uuid[]) AND n.email_status = 'pending'`);
  const mail = mailer();
  const results = await Promise.all(rows.map(async (r) => {
    if (!mail) return { id: r.id, status: "not_configured" };
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${mail.key}`, "Content-Type": "application/json", "Idempotency-Key": r.id },
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify({
          from: mail.from, to: [r.email], subject: `Church OS: ${r.title}`,
          text: `${r.title}\n\nOpen it in Church OS:\n${new URL(r.href, mail.origin).href}\n\nYou received this because you use Church OS.`,
        }),
      });
      return { id: r.id, status: response.ok ? "sent" : "failed" };
    } catch {
      return { id: r.id, status: "failed" };
    }
  }));
  await withTenant({ tenantId }, async (tx) => {
    for (const r of results) await tx`UPDATE notifications SET email_status = ${r.status} WHERE id = ${r.id}`;
  });
}
