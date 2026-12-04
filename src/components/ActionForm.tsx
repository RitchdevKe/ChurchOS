"use client";

import { useActionState, useEffect, useRef } from "react";
import { btnPrimary } from "@/components/ui";

export type ActionResult = { error?: string; ok?: string } | undefined;

export function ActionForm({
  action, submitLabel, children, className,
}: {
  action: (prev: ActionResult, form: FormData) => Promise<ActionResult>;
  submitLabel: string;
  children: React.ReactNode;
  className?: string;
}) {
  const [state, run, pending] = useActionState(action, undefined);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => { if (state?.ok) ref.current?.reset(); }, [state]);
  return (
    <form ref={ref} action={run} className={className ?? "space-y-3"}>
      {children}
      {state?.error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm font-semibold text-red-800">{state.error}</p>}
      {state?.ok && <p role="status" className="rounded-lg bg-mint/20 px-3 py-2 text-sm font-semibold text-ocean-900">{state.ok}</p>}
      <button type="submit" disabled={pending} className={btnPrimary}>{pending ? "Saving..." : submitLabel}</button>
    </form>
  );
}
