"use client";

import { useActionState } from "react";
import { confirmMfaEnrolment, signInAction, verifyMfa, type FormState } from "@/lib/auth/actions";
import { btnPrimary, inputCls, labelCls } from "@/components/ui";

function ErrorText({ state }: { state: FormState }) {
  return state?.error ? <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm font-semibold text-red-800">{state.error}</p> : null;
}

export function SignInForm() {
  const [state, action, pending] = useActionState(signInAction, undefined);
  return (
    <form action={action} className="space-y-4">
      <div>
        <label htmlFor="email" className={labelCls}>Email</label>
        <input id="email" name="email" type="email" autoComplete="username" required className={inputCls} />
      </div>
      <div>
        <label htmlFor="password" className={labelCls}>Password</label>
        <input id="password" name="password" type="password" autoComplete="current-password" required className={inputCls} />
      </div>
      <ErrorText state={state} />
      <button type="submit" disabled={pending} className={`${btnPrimary} w-full`}>{pending ? "Signing in..." : "Sign in"}</button>
    </form>
  );
}

export function MfaCodeForm({ mode }: { mode: "enrol" | "verify" }) {
  const [state, action, pending] = useActionState(mode === "enrol" ? confirmMfaEnrolment : verifyMfa, undefined);
  return (
    <form action={action} className="space-y-4">
      <div>
        <label htmlFor="code" className={labelCls}>6-digit code</label>
        <input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" required
          className={`${inputCls} text-center text-2xl tracking-[0.4em]`} />
      </div>
      <ErrorText state={state} />
      <button type="submit" disabled={pending} className={`${btnPrimary} w-full`}>{pending ? "Checking..." : mode === "enrol" ? "Confirm and continue" : "Verify"}</button>
    </form>
  );
}
