import {
  BarChart3, BookOpen, Building2, Landmark, LayoutDashboard, MessageSquare, Receipt, Settings, Truck, UserPlus, Users, Wallet, HeartHandshake,
  type LucideIcon,
} from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  BarChart3, BookOpen, Building2, Landmark, LayoutDashboard, MessageSquare, Receipt, Settings, Truck, UserPlus, Users, Wallet, HeartHandshake,
};

export function Icon({ name, className }: { name: string; className?: string }) {
  const C = ICONS[name] ?? LayoutDashboard;
  return <C className={className} aria-hidden="true" />;
}
