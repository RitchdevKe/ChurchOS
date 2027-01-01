import Link from "next/link";
import { notFound } from "next/navigation";
import { findSub, type Feature } from "@/lib/modules";
import { Card } from "@/components/ui";

export const PHASES: Record<number, string> = {
  1: "Phase 1 - Foundation", 2: "Phase 2 - Finance & accounting core", 3: "Phase 3 - Expenditure & procurement",
  4: "Phase 4 - Operations", 5: "Phase 5 - HR & Payroll", 6: "Phase 6 - Communications & reports", 7: "Phase 7 - Hardening & rollout",
};

/**
 * A submodule page: title, a tab per feature, and the active feature's
 * section. Features without a section yet show their planned phase.
 */
export function FeaturePage({
  moduleSlug, subSlug, tab, sections, keep, navigationInSection, compact = false, printable = false,
}: {
  moduleSlug: string;
  subSlug: string;
  tab?: string;
  compact?: boolean;
  /** The section prints as a document with its own heading, so the page banner stays off paper. */
  printable?: boolean;
  sections?: Record<string, (navigation?: React.ReactNode) => React.ReactNode>;
  /** Features that place the tab navigation in their own content. */
  navigationInSection?: string | string[];
  /** Query values carried across tabs (e.g. the selected books). */
  keep?: Record<string, string | undefined>;
}) {
  const found = findSub(moduleSlug, subSlug);
  if (!found) notFound();
  const { m, s } = found;
  const active: Feature = s.features.find((x) => x.slug === tab) ?? s.features.find((x) => x.ready) ?? s.features[0];
  const base = subSlug ? `/${m.slug}/${s.slug}` : `/${m.slug}`;
  const render = sections?.[active.slug];
  const sectionPlacesNavigation = !!render && (Array.isArray(navigationInSection)
    ? navigationInSection.includes(active.slug) : active.slug === navigationInSection);
  const extra = Object.entries(keep ?? {}).filter(([, v]) => v).map(([k, v]) => `&${k}=${encodeURIComponent(v!)}`).join("");
  const navigation = s.features.length > 1 && (
        <nav aria-label={`${s.label} features`} className="print:hidden mb-5 flex gap-1 overflow-x-auto rounded-2xl sm:flex-wrap border-2 border-ocean/20 bg-white p-1.5">
          {s.features.map((x) => {
            const current = x.slug === active.slug;
            return (
              <Link key={x.slug} href={`${base}?tab=${x.slug}${extra}`} aria-current={current ? "page" : undefined}
                className={`flex shrink-0 items-center gap-2 rounded-xl px-3.5 py-2.5 text-sm font-bold transition sm:py-2
                  ${current ? "bg-ocean text-white" : "text-ocean/80 hover:bg-ice"}`}>
                {current && <span className="h-1.5 w-1.5 rounded-full bg-mint" />}
                {x.label}
              </Link>
            );
          })}
        </nav>
  );

  return (
    <>
      {sectionPlacesNavigation ? <h1 className="sr-only">{active.label}</h1> : compact ? (
        <>
          <header className="mb-4">
            <p className="text-xs font-extrabold uppercase tracking-wider text-ocean/75">{m.label}</p>
            <h1 className="mt-1 text-2xl font-black text-ocean">{s.label}</h1>
          </header>
          {navigation}
        </>
      ) : (
        <>
          <header className={`${printable ? "print:hidden " : ""}relative mb-5 overflow-hidden rounded-2xl border-2 border-ocean bg-gradient-to-br from-ocean-900 via-ocean to-ocean-700 px-4 py-4 sm:px-6 sm:py-5 text-white shadow-md shadow-ocean/20`}>
            <span aria-hidden className="pointer-events-none absolute -right-10 -top-16 h-48 w-48 rounded-full bg-mint/15 blur-2xl" />
            <nav aria-label="Breadcrumb" className="text-xs font-extrabold uppercase tracking-[0.18em] text-mint">
              {m.label} <span className="mx-1 text-ice/50">›</span> {s.label}
            </nav>
            <h1 className="mt-1 text-2xl font-black tracking-tight">{s.label}</h1>
            {s.blurb && <p className="mt-1 hidden max-w-3xl sm:block text-sm text-ice/85">{s.blurb}</p>}
          </header>
          {navigation}
        </>
      )}
      {render ? render(sectionPlacesNavigation ? navigation : undefined) : (
        <Card>
          <p className="text-sm text-ink/80">
            <strong className="text-ocean">{active.label}</strong> is part of <strong className="text-ocean">{s.label}</strong> and
            is planned for <strong className="text-ocean">{PHASES[active.phase]}</strong> of the blueprint roadmap.
          </p>
        </Card>
      )}
    </>
  );
}
