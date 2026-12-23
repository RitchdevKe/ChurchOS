"use client";

import { useActionState, useEffect, useState } from "react";
import { confirmAuthenticatorLink, sendAuthenticatorLink } from "@/lib/auth/recovery-actions";

const buttonClass = "rounded-lg bg-mint px-4 py-2 text-sm font-bold text-ocean-900 disabled:opacity-50";

export function RequestAuthenticatorLink() {
  const [state, send, pending] = useActionState(sendAuthenticatorLink, undefined);
  return (
    <form action={send} className="mt-3 space-y-2">
      <p>Send a recovery link to the email on your account. Open it in this browser within ten minutes.</p>
      <button type="submit" disabled={pending} className={buttonClass}>{pending ? "Sending…" : "Email a recovery link"}</button>
      {state?.error ? <p role="alert">{state.error}</p> : state && <p role="status">Recovery link sent. Check your inbox.</p>}
    </form>
  );
}

export function ConfirmAuthenticatorLink() {
  const [token, setToken] = useState("");
  const [state, confirm, pending] = useActionState(confirmAuthenticatorLink, undefined);
  useEffect(() => {
    const hash = window.location.hash.slice(1);
    if (hash) {
      setToken(hash);
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, []);
  return (
    <form action={confirm} className="space-y-3">
      <input type="hidden" name="token" value={token} />
      <button type="submit" disabled={!token || pending} className={buttonClass}>{pending ? "Confirming…" : "Set up a new authenticator"}</button>
      {state?.error && <p role="alert">{state.error}</p>}
    </form>
  );
}
