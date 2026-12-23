import { RequestAuthenticatorLink } from "@/components/auth/AuthenticatorRecovery";
import { recoveryMailConfigured } from "@/lib/auth/recovery-mail";
import { requireContext } from "@/lib/auth/session";
import { AuthFrame } from "@/components/auth/AuthFrame";
import { MfaCodeForm } from "@/components/auth/forms";
import { SwitchAccount } from "@/components/auth/SwitchAccount";

export const dynamic = "force-dynamic";
export const metadata = { title: "Verify sign-in" };

export default async function MfaVerifyPage() {
  await requireContext({ allowPendingMfa: true });
  return (
    <AuthFrame title="Two-step verification" subtitle="Enter the 6-digit code from your authenticator app.">
      <MfaCodeForm mode="verify" />
      <details className="mt-4 text-sm text-ice/90">
        <summary className="cursor-pointer font-semibold">Lost access to your authenticator?</summary>
        {recoveryMailConfigured() ? <RequestAuthenticatorLink /> : <p className="mt-2">Recovery email is currently unavailable. Contact your diocesan administrator for help.</p>}
      </details>
      <SwitchAccount />
    </AuthFrame>
  );
}
