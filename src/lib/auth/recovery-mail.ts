import "server-only";

export function recoveryMailConfigured() {
  return Boolean(process.env.RESEND_API_KEY && process.env.AUTH_RECOVERY_FROM && process.env.AUTH_RECOVERY_ORIGIN);
}

export async function sendRecoveryMail(email: string, token: string) {
  const url = new URL("/mfa/recover", process.env.AUTH_RECOVERY_ORIGIN);
  if (url.protocol !== "https:" && !(process.env.NODE_ENV !== "production" && url.hostname === "127.0.0.1")) {
    throw new Error("Authenticator recovery requires an HTTPS origin.");
  }
  url.hash = token;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(8000),
    body: JSON.stringify({
      from: process.env.AUTH_RECOVERY_FROM,
      to: [email],
      subject: "Set up a new Church OS authenticator",
      text: `Open this link in the same browser where you signed in to Church OS, then confirm the reset. It expires in 10 minutes.\n\n${url.href}\n\nIf you did not request this, ignore this email.`,
    }),
  });
  if (!response.ok) throw new Error("Recovery email was rejected by the provider.");
}
