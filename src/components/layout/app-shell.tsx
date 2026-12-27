import Link from "next/link";
import { ThemeButton } from "@/components/theme/theme-toggle";
import { DeviceStarter } from "@/features/app/components/device-starter";
import { SignOutButton } from "@/features/auth/components/sign-out-button";
import { Logo } from "./logo";
import { MobileNav } from "./mobile-nav";
import { NavLinks, type NavItem } from "./nav-links";

type Props = {
  items: NavItem[];
  name: string;
  email: string;
  /** The organisation's name and logo, in place of the space17 logo. Light and dark versions. */
  brand?: { sidebar: React.ReactNode; header: React.ReactNode };
  children: React.ReactNode;
};

export function AppShell({ items, name, email, brand, children }: Props) {
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[260px_1fr]">
      <DeviceStarter />
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded focus:bg-white focus:p-3"
      >
        Skip to content
      </a>
      <aside className="glass-dark sticky top-0 hidden h-dvh flex-col p-4 text-white lg:flex">
        {brand ? (
          <div className="mb-2">{brand.sidebar}</div>
        ) : (
          <Link href="/" className="mb-6 px-2 py-2">
            <Logo inverse />
          </Link>
        )}
        <nav aria-label="Main" className="mt-4 flex-1 overflow-y-auto">
          <NavLinks items={items} />
        </nav>
        {brand && <PoweredBy />}
        <div className="flex items-center gap-2 border-t border-white/10 pt-4">
          <Link
            href="/account"
            className="rounded-control min-w-0 flex-1 p-2 transition-colors hover:bg-white/10"
          >
            <span className="block truncate text-sm font-medium">{name}</span>
            <span className="block truncate text-xs text-neutral-400">{email}</span>
          </Link>
          <ThemeButton className="text-neutral-400 hover:bg-white/10 hover:text-white" />
          <SignOutButton compact className="text-neutral-400 hover:bg-white/10 hover:text-white" />
        </div>
      </aside>
      <div className="min-w-0">
        <header className="border-line bg-paper sticky top-0 z-20 flex items-center justify-between border-b px-4 py-2.5 lg:hidden">
          {brand ? (
            <div className="min-w-0 flex-1">{brand.header}</div>
          ) : (
            <Link href="/">
              <Logo />
            </Link>
          )}
          <div className="flex shrink-0 items-center gap-1">
            <ThemeButton className="text-muted hover:bg-ink/5 hover:text-ink" />
            <Link href="/account" className="rounded-control px-3 py-2 text-sm font-medium">
              Account
            </Link>
            <SignOutButton compact className="text-muted hover:bg-ink/5 hover:text-ink" />
          </div>
        </header>
        {/* Full width, so tables have room on wide screens. */}
        <main id="content" className="px-4 py-8 pb-28 sm:px-8 lg:py-12">
          {children}
        </main>
      </div>
      <nav
        aria-label="Mobile"
        className="border-line bg-paper fixed inset-x-0 bottom-0 z-20 border-t px-2 pb-[env(safe-area-inset-bottom)] lg:hidden"
      >
        <MobileNav items={items} />
      </nav>
    </div>
  );
}

/** A small credit card above the account, under the organisation's own branding. */
function PoweredBy() {
  return (
    <div className="rounded-control mb-3 flex items-center gap-3 border border-white/10 bg-white/5 p-3">
      <svg viewBox="0 0 32 32" className="size-7 shrink-0" aria-hidden>
        <rect width="32" height="32" rx="8" fill="#fff" />
        <rect x="8" y="8" width="7" height="16" rx="2" fill="#0a0a0a" />
        <rect x="18" y="8" width="6" height="6" rx="2" fill="#a30d1a" />
        <rect x="18" y="17" width="6" height="7" rx="2" fill="#0a0a0a" />
      </svg>
      <div className="min-w-0 leading-tight">
        <p className="text-xs text-neutral-400">
          Powered by <span className="font-semibold text-white">space17</span>
        </p>
        <p className="mt-0.5 truncate text-[11px] text-neutral-500">Software and AI</p>
      </div>
    </div>
  );
}
