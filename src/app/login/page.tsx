import { redirect } from "next/navigation";
import { readSession } from "@/lib/auth/session";
import { AuthFrame } from "@/components/auth/AuthFrame";
import { SignInForm } from "@/components/auth/forms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ welcome?: string }> }) {
  if (await readSession()) redirect("/dashboard");
  const { welcome } = await searchParams;
  return (
    <AuthFrame title={welcome ? "Password set" : "Welcome back"} subtitle={welcome ? "Sign in with your email and new password" : "Sign in to your account"}>
      <SignInForm />
    </AuthFrame>
  );
}
