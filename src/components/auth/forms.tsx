"use client";

import { useActionState, useState } from "react";
import { Eye, EyeOff, KeyRound, Lock, Mail } from "lucide-react";
import { acceptInvitation, confirmMfaEnrolment, signInAction, verifyMfa, type FormState } from "@/lib/auth/actions";

const label = "mb-1.5 block text-xs font-extrabold uppercase tracking-wider text-ice/85";
const field =
  "w-full rounded-xl border-2 border-transparent bg-ice py-3 pl-11 pr-4 text-[15px] text-ink placeholder:text-ink/40 focus:border-mint focus:outline-none";
const submit =
  "w-full rounded-xl bg-gradient-to-r from-mint to-mint-600 py-3 text-[15px] font-extrabold text-ocean-950 shadow-lg shadow-mint/20 transition hover:brightness-105 disabled:opacity-60";

function ErrorText({ state }: { state: FormState }) {
  return state?.error
    ? <p role="alert" className="rounded-xl border border-red-300/40 bg-red-500/15 px-3 py-2 text-sm font-semibold text-red-100">{state.error}</p>
    : null;
}

export function SignInForm() {
  const [state, action, pending] = useActionState(signInAction, undefined);
  const [show, setShow] = useState(false);
  return (
    <form action={action} className="space-y-5">
      <div>
        <label htmlFor="email" className={label}>Email</label>
        <div className="relative">
          <Mail aria-hidden className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-ocean/60" />
          <input id="email" name="email" type="email" autoComplete="username" required placeholder="you@diocese.org" className={field} />
        </div>
      </div>
      <div>
        <label htmlFor="password" className={label}>Password</label>
        <div className="relative">
          <Lock aria-hidden className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-ocean/60" />
          <input id="password" name="password" type={show ? "text" : "password"} autoComplete="current-password" required className={`${field} pr-12`} />
          <button type="button" onClick={() => setShow((v) => !v)} aria-label={show ? "Hide password" : "Show password"}
            className="absolute right-3 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-ocean/60 hover:text-ocean">
            {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        </div>
      </div>
      <ErrorText state={state} />
      <button type="submit" disabled={pending} className={submit}>{pending ? "Signing in..." : "Sign in"}</button>
    </form>
  );
}

export function MfaCodeForm({ mode }: { mode: "enrol" | "verify" }) {
  const [state, action, pending] = useActionState(mode === "enrol" ? confirmMfaEnrolment : verifyMfa, undefined);
  return (
    <form action={action} className="space-y-5">
      <div>
        <label htmlFor="code" className={label}>6-digit code</label>
        <div className="relative">
          <KeyRound aria-hidden className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-ocean/60" />
          <input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" required
            className={`${field} text-center text-2xl tracking-[0.4em]`} />
        </div>
      </div>
      <ErrorText state={state} />
      <button type="submit" disabled={pending} className={submit}>{pending ? "Checking..." : mode === "enrol" ? "Confirm and continue" : "Verify"}</button>
    </form>
  );
}

/** Set a password from an invitation link (the token is bound into the action, never sent as a field). */
export function SetPasswordForm({ token, email }: { token: string; email: string }) {
  const [state, action, pending] = useActionState(acceptInvitation.bind(null, token), undefined);
  const [show, setShow] = useState(false);
  return (
    <form action={action} className="space-y-5">
      <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
      {([["password", "New password"], ["confirm", "Type it again"]] as const).map(([name, text]) => (
        <div key={name}>
          <label htmlFor={name} className={label}>{text}</label>
          <div className="relative">
            <Lock aria-hidden className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-ocean/60" />
            <input id={name} name={name} type={show ? "text" : "password"} autoComplete="new-password" required minLength={12} className={`${field} pr-12`} />
            {name === "password" && (
              <button type="button" onClick={() => setShow((v) => !v)} aria-label={show ? "Hide passwords" : "Show passwords"}
                className="absolute right-3 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-ocean/60 hover:text-ocean">
                {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            )}
          </div>
        </div>
      ))}
      <p className="text-xs text-ice/70">At least 12 characters, with letters and numbers.</p>
      <ErrorText state={state} />
      <button type="submit" disabled={pending} className={submit}>{pending ? "Saving..." : "Set password"}</button>
    </form>
  );
}
