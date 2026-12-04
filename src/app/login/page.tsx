import { redirect } from "next/navigation";
import { readSession } from "@/lib/auth/session";
import { AuthFrame } from "@/components/auth/AuthFrame";
import { SignInForm } from "@/components/auth/forms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign in" };

export default async function LoginPage() {
  if (await readSession()) redirect("/dashboard");
  return (
    <AuthFrame title="Sign in" subtitle="Use the account your diocese created for you.">
      <SignInForm />
    </AuthFrame>
  );
}
