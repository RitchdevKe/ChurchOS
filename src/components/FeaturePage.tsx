import Link from "next/link";
import { notFound } from "next/navigation";
import { findSub, type Feature } from "@/lib/modules";
import { Card, PageHeader } from "@/components/ui";

export const PHASES: Record<number, string> = {
  1: "Phase 1 - Foundation", 2: "Phase 2 - Finance & accounting core", 3: "Phase 3 - Expenditure & procurement",
  4: "Phase 4 - Operations", 5: "Phase 5 - HR & Payroll", 6: "Phase 6 - Communications & reports", 7: "Phase 7 - Hardening & rollout",
};

/**
 * A submodule page: title, a tab per feature, and the active feature's
 * section. Features without a section yet show their planned phase.
 */
export function FeaturePage({
  moduleSlug, subSlug, tab, sections,
}: {
  moduleSlug: string;
  subSlug: string;
  tab?: string;
  sections?: Record<string, () => React.ReactNode>;
}) {
  const found = findSub(moduleSlug, subSlug);
  if (!found) notFound();
  const { m, s } = found;
  const active: Feature = s.features.find((x) => x.slug === tab) ?? s.features.find((x) => x.ready) ?? s.features[0];
  const base = subSlug ? `/${m.slug}/${s.slug}` : `/${m.slug}`;
  const render = sections?.[active.slug];

  return (
    <>
      <PageHeader title={s.label} crumbs={[{ label: m.label }, { label: s.label }]} />
      {s.features.length > 1 && (
        <nav aria-label={`${s.label} features`} className="mb-5 flex flex-wrap gap-1 rounded-2xl border-2 border-ocean/20 bg-white p-1.5">
          {s.features.map((x) => {
            const current = x.slug === active.slug;
            return (
              <Link key={x.slug} href={`${base}?tab=${x.slug}`} aria-current={current ? "page" : undefined}
                className={`flex items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-bold transition
                  ${current ? "bg-ocean text-white" : "text-ocean/80 hover:bg-ice"}`}>
                {current && <span className="h-1.5 w-1.5 rounded-full bg-mint" />}
                {x.label}
                {!x.ready && <span className={`rounded px-1.5 text-[10px] ${current ? "bg-ocean-800 text-ice/70" : "bg-ice text-ocean/50"}`}>P{x.phase}</span>}
              </Link>
            );
          })}
        </nav>
      )}
      {render ? render() : (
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
