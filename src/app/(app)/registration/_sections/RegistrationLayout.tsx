import { Plus } from "lucide-react";

export function RegistrationHeading({ title, navigation, children }: {
  title: string; navigation?: React.ReactNode; children: React.ReactNode;
}) {
  return <>
    <header className="mb-4">
      <p className="text-xs font-extrabold uppercase tracking-wider text-ocean/75">Registration</p>
      <p aria-hidden className="mt-1 text-2xl font-black text-ocean">{title}</p>
    </header>
    {navigation}
    {children}
  </>;
}

export function RegistrationForm({ title, children }: { title: string; children: React.ReactNode }) {
  return <details className="group rounded-2xl border border-ice-200 bg-white shadow-sm">
    <summary className="flex cursor-pointer list-none items-center justify-between gap-3 p-4 font-bold text-ocean [&::-webkit-details-marker]:hidden">
      {title}
      <Plus aria-hidden className="h-4 w-4 shrink-0 transition-transform group-open:rotate-45" />
    </summary>
    <div className="border-t border-ice-200 p-4">{children}</div>
  </details>;
}
