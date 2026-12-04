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
      <SwitchAccount />
    </AuthFrame>
  );
}
