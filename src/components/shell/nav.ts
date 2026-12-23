import type { NavGroup } from "./types";

export const under = (pathname: string, href: string) => pathname === href || pathname.startsWith(href + "/");

/** The menu link for a page: the longest address it sits under, so /fleet/insurance is not also "Vehicles". */
export function currentHref(nav: NavGroup[], pathname: string): string | null {
  let best: { href: string; length: number } | null = null;
  for (const link of nav.flatMap((g) => g.links)) {
    for (const base of [link.href, ...(link.also ?? [])]) {
      if (under(pathname, base) && base.length > (best?.length ?? 0)) best = { href: link.href, length: base.length };
    }
  }
  return best?.href ?? null;
}
