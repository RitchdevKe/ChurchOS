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

/** Pages people set out from, and what their back buttons say. */
export const STARTS: Record<string, string> = {
  "/dashboard": "Overview", "/home": "Quick stats", "/requests": "My requests", "/requests/desk": "Department desk", "/approvals": "Approvals", "/notifications": "Notifications",
};

/**
 * Where the back button goes. `origin` is the start page this one was reached from, or null when it was opened from the menu.
 * Overview and Quick stats have none. Features of Quick stats, and request pages however they were opened, go back to it.
 */
export function backTo(pathname: string, origin: string | null): { href: string; label: string } | null {
  const to = (href: string) => ({ href, label: STARTS[href] });
  if (pathname === "/home" || under(pathname, "/dashboard")) return null;
  if (pathname in STARTS) return to("/home");
  if (under(pathname, "/requests") && (!origin || origin === "/dashboard")) return to("/home");
  return origin && origin in STARTS ? to(origin) : null;
}
