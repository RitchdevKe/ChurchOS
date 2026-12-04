"use client";

import { useActionState, useEffect, useRef } from "react";
import { btnPrimary } from "@/components/ui";

export type ActionResult = { error?: string; ok?: string } | undefined;

export function ActionForm({
  action, submitLabel, children, className, submitClassName, resetOnSuccess = true, footer, confirm, readOnly = false,
}: {
  action: (prev: ActionResult, form: FormData) => Promise<ActionResult>;
  submitLabel: string;
  children?: React.ReactNode;
  className?: string;
  submitClassName?: string;
  /** Clear the form after a successful save (off for edit forms). */
  resetOnSuccess?: boolean;
  /** Extra content placed beside the submit button. */
  footer?: React.ReactNode;
  /** Ask the user to confirm before submitting. */
  confirm?: string;
  /** View-only: no submit button. The server still re-checks permission on every save. */
  readOnly?: boolean;
}) {
  const [state, run, pending] = useActionState(action, undefined);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => { if (state?.ok && resetOnSuccess) ref.current?.reset(); }, [state, resetOnSuccess]);
  return (
    <form ref={ref} action={run} className={className ?? "space-y-3"}
      onSubmit={confirm ? (e) => { if (!window.confirm(confirm)) e.preventDefault(); } : undefined}>
      {children}
      {state?.error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm font-semibold text-red-800 sm:col-span-full">{state.error}</p>}
      {state?.ok && <p role="status" className="rounded-lg bg-mint/20 px-3 py-2 text-sm font-semibold text-ocean-900 sm:col-span-full">{state.ok}</p>}
      {!readOnly && <div className="flex flex-wrap items-center gap-2 sm:col-span-full">
        <button type="submit" disabled={pending} className={submitClassName ?? btnPrimary}>{pending ? "Saving..." : submitLabel}</button>
        {footer}
      </div>}
    </form>
  );
}
