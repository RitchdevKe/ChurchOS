import QRCode from "qrcode";
import { requireContext } from "@/lib/auth/session";
import { beginMfaEnrolment } from "@/lib/auth/actions";
import { totpUri } from "@/lib/auth/mfa";
import { AuthFrame } from "@/components/auth/AuthFrame";
import { MfaCodeForm } from "@/components/auth/forms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Set up two-step verification" };

export default async function MfaEnrolPage() {
  const ctx = await requireContext({ allowPendingMfa: true });
  const secret = await beginMfaEnrolment();
  const qr = await QRCode.toDataURL(totpUri(secret, ctx.user.email), { margin: 1, width: 200, color: { dark: "#0C2A49" } });
  return (
    <AuthFrame title="Set up two-step verification"
      subtitle="Your role handles finance, HR or administration, so it needs a second step at sign-in.">
      <ol className="mb-4 list-decimal space-y-1 pl-5 text-sm text-ink/80">
        <li>Open an authenticator app (Google Authenticator, Microsoft Authenticator or similar).</li>
        <li>Scan this code, or type the key below.</li>
        <li>Enter the 6-digit code the app shows.</li>
      </ol>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={qr} alt="QR code for your authenticator app" width={200} height={200} className="mx-auto rounded-xl border-2 border-ocean p-2" />
      <p className="mt-3 break-all rounded-lg bg-ice px-3 py-2 text-center font-mono text-xs text-ocean">{secret}</p>
      <div className="mt-5"><MfaCodeForm mode="enrol" /></div>
    </AuthFrame>
  );
}
