"use client";

import {
  Banknote,
  Bell,
  Building2,
  ChartColumn,
  CircleCheck,
  ClipboardList,
  FileText,
  Gauge,
  KeyRound,
  Landmark,
  Network,
  Receipt,
  ScrollText,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const ICONS = {
  dashboard: Gauge,
  requests: FileText,
  expenses: Receipt,
  approvals: CircleCheck,
  reports: ClipboardList,
  spending: ChartColumn,
  payments: Banknote,
  budget: Wallet,
  notifications: Bell,
  members: Users,
  departments: Network,
  roles: KeyRound,
  configuration: SlidersHorizontal,
  settings: Settings2,
  audit: ScrollText,
  organisation: Building2,
  bank: Landmark,
  platform: ShieldCheck,
} satisfies Record<string, LucideIcon>;
export type NavItem = {
  href: string;
  label: string;
  icon: keyof typeof ICONS;
  exact?: boolean;
  count?: number;
  /** Something the person still has to do here, read out to screen readers. */
  flag?: string;
};

export function NavCount({
  count,
  flag,
  className,
}: {
  count?: number;
  flag?: string;
  className?: string;
}) {
  if (flag)
    return (
      <span
        className={cn(
          "bg-brand grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-[11px] font-semibold text-white",
          className,
        )}
      >
        !<span className="sr-only"> {flag}</span>
      </span>
    );
  if (!count) return null;
  return (
    <span
      className={cn(
        "bg-brand grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-[11px] font-semibold text-white",
        className,
      )}
    >
      {count > 99 ? "99+" : count}
      <span className="sr-only"> waiting</span>
    </span>
  );
}

export const NAV_ICONS: Record<NavItem["icon"], LucideIcon> = ICONS;

export function isActive({ href, exact }: NavItem, path: string) {
  return exact ? path === href : path === href || path.startsWith(`${href}/`);
}

export function NavLinks({ items }: { items: NavItem[] }) {
  const path = usePathname();
  return (
    <ul className="space-y-1">
      {items.map((item) => {
        const active = isActive(item, path);
        const Icon = ICONS[item.icon];
        return (
          <li key={item.href}>
            <Link
              href={item.href}
              aria-current={active ? "page" : undefined}
              data-tour={`nav-${item.icon}`}
              className={cn(
                "rounded-control flex items-center gap-3 px-3 py-2 text-sm font-medium transition-colors duration-150",
                active
                  ? "bg-white/[0.1] text-white"
                  : "text-neutral-400 hover:bg-white/[0.06] hover:text-white",
              )}
            >
              <Icon className="size-4 shrink-0" aria-hidden />
              {item.label}
              <NavCount count={item.count} flag={item.flag} className="ml-auto" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
