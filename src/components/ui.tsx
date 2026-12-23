import Link from "next/link";
import clsx from "clsx";

export function PageHeader({ title, subtitle, crumbs, actions }: {
  title: string; subtitle?: string; crumbs?: { label: string; href?: string }[]; actions?: React.ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        {crumbs && (
          <nav aria-label="Breadcrumb" className="mb-1 text-xs font-semibold uppercase tracking-wider text-ocean/70">
            {crumbs.map((c, i) => (
              <span key={i}>
                {i > 0 && <span className="mx-1.5">/</span>}
                {c.href ? <Link href={c.href} className="hover:text-ocean">{c.label}</Link> : c.label}
              </span>
            ))}
          </nav>
        )}
        <h1 className="text-2xl font-extrabold text-ocean">{title}</h1>
        {subtitle && <p className="mt-1 max-w-3xl text-sm text-ink/70">{subtitle}</p>}
      </div>
      {actions}
    </div>
  );
}

export function Card({ title, children, className, actions }: {
  title?: string; children: React.ReactNode; className?: string; actions?: React.ReactNode;
}) {
  return (
    <section className={clsx("rounded-2xl border border-ice-200 bg-white p-4 shadow-sm sm:p-5", className)}>
      {(title || actions) && (
        <div className="mb-3 flex items-center justify-between gap-2">
          {title && <h2 className="text-sm font-extrabold uppercase tracking-wider text-ocean">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className="rounded-2xl border border-ice-200 bg-white p-4 shadow-sm">
      <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-ocean/70">
        <span className="h-2 w-2 rounded-full bg-mint" />{label}
      </div>
      <div className="mt-2 text-3xl font-extrabold tabular-nums text-ocean">{value}</div>
      {hint && <div className="mt-1 text-xs text-ink/60">{hint}</div>}
    </div>
  );
}

export function Badge({ children, tone = "ocean" }: { children: React.ReactNode; tone?: "ocean" | "mint" | "grey" | "amber" }) {
  const tones = {
    ocean: "bg-ocean/10 text-ocean",
    mint: "bg-mint/25 text-ocean-900",
    grey: "bg-ink/5 text-ink/60",
    amber: "bg-amber-100 text-amber-900",
  };
  return <span className={clsx("inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-bold", tones[tone])}>{children}</span>;
}

export function Table({ head, children, empty }: { head: string[]; children: React.ReactNode; empty?: string }) {
  const hasRows = Array.isArray(children) ? children.length > 0 : !!children;
  return (
    <div className="overflow-x-auto rounded-xl border border-ice-200">
      <table className="w-full text-left text-sm">
        <thead className="bg-ocean text-xs uppercase tracking-wider text-white">
          <tr>{head.map((h) => <th key={h} scope="col" className="px-3 py-2.5 font-bold">{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-ice-200 bg-white">
          {hasRows ? children : (
            <tr><td colSpan={head.length} className="px-3 py-6 text-center text-ink/50">{empty ?? "Nothing here yet."}</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export const Td = ({ children, className }: { children?: React.ReactNode; className?: string }) =>
  <td className={clsx("px-3 py-2.5 align-top", className)}>{children}</td>;

export const inputCls =
  "w-full rounded-lg border border-ice-200 bg-ice-50 px-3 py-2.5 text-base sm:py-2 sm:text-sm focus:border-ocean focus:outline-none focus:ring-2 focus:ring-ocean/20";
export const labelCls = "mb-1 block text-xs font-bold uppercase tracking-wider text-ocean/80";
export const btnPrimary =
  "inline-flex items-center justify-center gap-2 min-h-11 rounded-lg bg-ocean px-4 py-2 text-sm font-bold text-white sm:min-h-0 hover:bg-ocean-700 disabled:opacity-50";
export const btnAccent =
  "inline-flex items-center justify-center gap-2 rounded-lg bg-mint px-4 py-2 text-sm font-bold text-ocean-950 hover:bg-mint-600";

export function NoAccess() {
  return (
    <Card>
      <p className="text-sm text-ink/70">You do not have permission to view this page in your current scope.</p>
    </Card>
  );
}

export function fmtDate(d: Date | string | null | undefined, tz = "Africa/Nairobi") {
  if (!d) return "-";
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, day: "2-digit", month: "short", year: "numeric" }).format(new Date(d));
}

export function fmtDateTime(d: Date | string | null | undefined, tz = "Africa/Nairobi") {
  if (!d) return "-";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: tz, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  }).format(new Date(d));
}

export function SectionIntro({ text, actions }: { text: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <p className="max-w-3xl text-sm text-ink/70">{text}</p>
      {actions}
    </div>
  );
}

export const btnGhost =
  "inline-flex items-center justify-center gap-2 rounded-lg border-2 border-ocean/20 bg-white px-4 py-2 text-sm font-bold text-ocean hover:border-ocean/40 hover:bg-ice disabled:opacity-50";
export const btnDanger =
  "inline-flex items-center justify-center gap-2 rounded-lg border-2 border-red-200 min-h-11 bg-red-50 px-3 py-1.5 sm:min-h-0 text-xs font-bold text-red-800 hover:bg-red-100 disabled:opacity-50";
export const btnMint =
  "inline-flex items-center justify-center gap-2 rounded-lg border-2 border-mint min-h-11 bg-mint/15 px-3 py-1.5 sm:min-h-0 text-xs font-bold text-ocean-900 hover:bg-mint/30 disabled:opacity-50";

/** Labelled input for settings forms. */
export function Field({ label, name, hint, className, id, ...rest }: {
  label: string; name: string; hint?: string; className?: string;
} & React.InputHTMLAttributes<HTMLInputElement>) {
  const inputId = id ?? name;
  return (
    <div className={className}>
      <label className={labelCls} htmlFor={inputId}>{label}</label>
      <input id={inputId} name={name} className={inputCls} {...rest} />
      {hint && <p className="mt-1 text-xs text-ink/60">{hint}</p>}
    </div>
  );
}

export function ReadOnlyNote({ show }: { show: boolean }) {
  return show ? <p className="mt-3 text-xs font-semibold text-ink/60">You can view these settings but your role cannot change them.</p> : null;
}
