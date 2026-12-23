/** `also`: other addresses that belong to the link, such as a record page kept outside its list. */
export type NavLink = { label: string; href: string; also?: string[] };
export type NavGroup = { id: string; label: string; icon: string; links: NavLink[] };
export type ShellCounts = { unread: number; waiting: number };
export type ShellUser = { displayName: string; email: string; initials: string };
export type ShellTenant = { name: string; scopeLabel: string; dateLabel: string; logoUrl?: string | null };
