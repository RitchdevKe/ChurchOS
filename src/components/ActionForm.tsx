"use client";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import { btnPrimary } from "@/components/ui";

/** `link`: a value shown once for copying (for example an invitation link that is never stored). */
export type ActionResult = { error?: string; ok?: string; link?: string } | undefined;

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
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  useEffect(() => { if (state?.ok && resetOnSuccess) ref.current?.reset(); }, [state, resetOnSuccess]);
  // Submitted by hand rather than via `action={run}`: React 19 clears a form after
  // every action submit, which wiped what the user typed when a save was refused.
  // Now the form is cleared only after a successful save (resetOnSuccess above).
  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!ready || pending || (confirm && !window.confirm(confirm))) return;
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLElement | null;
    const data = new FormData(e.currentTarget, submitter);
    startTransition(() => run(data));
  };
  return (
    <form ref={ref} method="post" onSubmit={onSubmit} className={className ?? "space-y-3"}>
      {children}
      {state?.error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm font-semibold text-red-800 sm:col-span-full">{state.error}</p>}
      {state?.ok && <p role="status" className="rounded-lg bg-mint/20 px-3 py-2 text-sm font-semibold text-ocean-900 sm:col-span-full">{state.ok}</p>}
      {state?.link && <CopyLink value={state.link} />}
      {!readOnly && <div className="flex flex-wrap items-center gap-2 sm:col-span-full">
        <button type="submit" disabled={!ready || pending} className={submitClassName ?? btnPrimary}>{pending ? "Saving..." : submitLabel}</button>
        {footer}
      </div>}
    </form>
  );
}

function CopyLink({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex gap-2 sm:col-span-full">
      <input readOnly value={value} aria-label="Link to copy" onFocus={(e) => e.currentTarget.select()}
        className="min-w-0 flex-1 rounded-lg border border-ocean/20 bg-white px-3 py-2 font-mono text-xs text-ink" />
      <button type="button" className="rounded-lg bg-ocean px-3 py-2 text-xs font-bold text-white"
        onClick={() => navigator.clipboard.writeText(value).then(() => setCopied(true))}>{copied ? "Copied" : "Copy"}</button>
    </div>
  );
}
