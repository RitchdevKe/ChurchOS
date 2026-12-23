import QRCode from "qrcode";
import { requireContext } from "@/lib/auth/session";
import { beginMfaEnrolment } from "@/lib/auth/actions";
import { totpUri } from "@/lib/auth/mfa";
import { AuthFrame } from "@/components/auth/AuthFrame";
import { MfaCodeForm } from "@/components/auth/forms";
import { SwitchAccount } from "@/components/auth/SwitchAccount";

export const dynamic = "force-dynamic";
export const metadata = { title: "Set up two-step verification" };

export default async function MfaEnrolPage() {
  const ctx = await requireContext({ allowPendingMfa: true });
  const secret = await beginMfaEnrolment();
  const qr = await QRCode.toDataURL(totpUri(secret, ctx.user.email), { margin: 1, width: 200, color: { dark: "#0C2A49" } });
  return (
    <AuthFrame title="Set up two-step verification"
      subtitle={ctx.user.mfaRecoveryRequired ? "Scan a new QR code to finish recovering your account." : "Your role requires two-step verification."}>
      <ol className="mb-4 list-decimal space-y-1 pl-5 text-sm text-ice/80">
        <li>Open an authenticator app (Google Authenticator, Microsoft Authenticator or similar).</li>
        <li>Scan this code, or type the key below.</li>
        <li>Enter the 6-digit code the app shows.</li>
      </ol>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={qr} alt="QR code for your authenticator app" width={200} height={200} className="mx-auto rounded-xl border-2 border-mint/60 bg-white p-2" />
      <p className="mt-3 break-all rounded-lg bg-ocean-900 px-3 py-2 text-center font-mono text-xs text-mint">{secret}</p>
      <div className="mt-5"><MfaCodeForm mode="enrol" /><SwitchAccount /></div>
    </AuthFrame>
  );
}
