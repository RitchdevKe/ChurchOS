import Link from "next/link";
import { AuthFrame } from "@/components/auth/AuthFrame";
import { ConfirmAuthenticatorLink } from "@/components/auth/AuthenticatorRecovery";
import { readSession } from "@/lib/auth/session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Recover your authenticator", robots: { index: false, follow: false } };

export default async function RecoverAuthenticatorPage() {
  const session = await readSession();
  return (
    <AuthFrame title="Recover your authenticator" subtitle="Set up a new authenticator for Church OS. This ends your other sessions.">
      {session && !session.mfa_verified_at ? <ConfirmAuthenticatorLink /> : (
        <p className="text-sm text-white">Open the email link in the browser where you requested it. <Link href="/login" className="underline">Sign in again</Link></p>
      )}
    </AuthFrame>
  );
}
