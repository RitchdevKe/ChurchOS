"use client";

import { useOptimistic, useState, useTransition } from "react";
import type { ActionResult } from "@/components/ActionForm";

/**
 * An on/off switch that saves immediately through a server action. The
 * server re-checks permission; on refusal the switch flips back and the
 * reason is shown.
 */
export function LiveToggle({
  on, action, label, disabled, onText = "Allow", offText = "Deny",
}: {
  on: boolean;
  action: (next: boolean) => Promise<ActionResult>;
  label: string;
  disabled?: boolean;
  onText?: string;
  offText?: string;
}) {
  const [value, setValue] = useOptimistic(on);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();

  return (
    <div className="flex items-center justify-end gap-2">
      {error && <span role="alert" className="max-w-[220px] text-right text-[11px] font-semibold text-red-700">{error}</span>}
      <button
        type="button" role="switch" aria-checked={value} aria-label={label} disabled={disabled || pending}
        onClick={() => start(async () => {
          setError(undefined);
          setValue(!value);
          const r = await action(!value);
          if (r?.error) setError(r.error);
        })}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border-2 transition disabled:cursor-not-allowed disabled:opacity-50
          ${value ? "border-mint bg-mint" : "border-ocean/25 bg-ice-200"}`}
      >
        <span className={`inline-block h-4 w-4 rounded-full bg-white shadow transition ${value ? "translate-x-[22px]" : "translate-x-[3px]"}`} />
      </button>
      <span className={`w-12 text-xs font-bold ${value ? "text-ocean" : "text-ink/50"}`}>{value ? onText : offText}</span>
    </div>
  );
}
