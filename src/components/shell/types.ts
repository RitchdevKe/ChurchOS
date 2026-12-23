export type NavSub = { label: string; href: string; ready: boolean; phase: number; locked: boolean };
export type NavModule = { id: string; label: string; icon: string; href: string; locked: boolean; subs: NavSub[] };
export type ShellCounts = { unread: number; waiting: number };
export type ShellUser = { displayName: string; email: string; initials: string };
export type ShellTenant = { name: string; scopeLabel: string; dateLabel: string; logoUrl?: string | null };
