import {
  BarChart3, BookOpen, Building2, LayoutDashboard, MessageSquare, Receipt, Settings, UserPlus, Users, Wallet,
  type LucideIcon,
} from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  BarChart3, BookOpen, Building2, LayoutDashboard, MessageSquare, Receipt, Settings, UserPlus, Users, Wallet,
};

export function Icon({ name, className }: { name: string; className?: string }) {
  const C = ICONS[name] ?? LayoutDashboard;
  return <C className={className} aria-hidden="true" />;
}
