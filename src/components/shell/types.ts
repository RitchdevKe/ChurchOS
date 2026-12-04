export type NavSub = { label: string; href: string; ready: boolean; phase: number };
export type NavModule = { id: string; label: string; icon: string; href: string; subs: NavSub[] };
export type ShellUser = { displayName: string; email: string; initials: string };
export type ShellTenant = { name: string; scopeLabel: string; dateLabel: string };
