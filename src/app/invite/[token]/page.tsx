import Link from "next/link";
import { getSql } from "@/lib/db";
import { hashToken } from "@/lib/auth/crypto";
import { AuthFrame } from "@/components/auth/AuthFrame";
import { SetPasswordForm } from "@/components/auth/forms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Set your password", referrer: "no-referrer" };

/** Public page: a one-time invitation link. Shows nothing about the account unless the link is valid. */
export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [inv] = /^[A-Za-z0-9_-]{20,100}$/.test(token)
    ? await getSql()<{ email: string; display_name: string; diocese: string }[]>`
        SELECT email, display_name, diocese FROM auth_find_invitation(${hashToken(token)})`
    : [];
  if (!inv) {
    return (
      <AuthFrame title="This link no longer works" subtitle="It has expired, has already been used, or was withdrawn.">
        <p className="text-sm text-ice/80">Ask your administrator to send you a new link.</p>
        <Link href="/login" className="mt-5 inline-block text-sm font-bold text-mint underline">Go to sign-in</Link>
      </AuthFrame>
    );
  }
  return (
    <AuthFrame title={`Welcome, ${inv.display_name}`} subtitle={`Set a password for your ${inv.diocese} login (${inv.email}).`}>
      <SetPasswordForm token={token} email={inv.email} />
    </AuthFrame>
  );
}
