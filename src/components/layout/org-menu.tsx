"use client";

import { Check, ChevronsUpDown } from "lucide-react";
import Link from "next/link";
import { Popover } from "radix-ui";
import { cn } from "@/lib/utils";
import { OrgMark, type OrgSummary } from "./org-mark";

type Props = {
  current: OrgSummary;
  organisations: OrgSummary[];
  /** Light text for the dark sidebar; dark text for the phone header. */
  inverse?: boolean;
};

/** Which organisation you're in. For people in several, it also switches between them. */
export function OrgMenu({ current, organisations, inverse = false }: Props) {
  const label = (
    <>
      <OrgMark org={current} />
      {/* A long name shortens with "…" but RMS always shows, like the space17 RMS logo. */}
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5 text-left">
        <span
          className={cn("min-w-0 truncate font-semibold", inverse ? "text-white" : "text-ink")}
          data-testid="org-name"
        >
          {current.name}
        </span>
        <span className={cn("shrink-0", inverse ? "text-neutral-400" : "text-muted")}>RMS</span>
      </span>
    </>
  );
  const box = cn(
    "rounded-control flex w-full min-w-0 items-center gap-3 p-1.5 transition-colors",
    inverse ? "hover:bg-white/10" : "hover:bg-ink/5",
  );
  if (organisations.length < 2)
    return (
      <Link href={`/o/${current.slug}`} className={box}>
        {label}
      </Link>
    );
  return (
    <Popover.Root>
      <Popover.Trigger className={box} aria-label={`${current.name}. Switch organisation`}>
        {label}
        <ChevronsUpDown
          className={cn("size-4 shrink-0", inverse ? "text-neutral-400" : "text-muted")}
          aria-hidden
        />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={8}
          collisionPadding={12}
          className="rounded-card glass animate-pop-in z-50 w-[min(18rem,calc(100vw-1.5rem))] border p-1.5 shadow-[0_20px_50px_-20px_rgb(10_10_10/0.35)]"
        >
          <p className="text-muted px-2.5 pt-1.5 pb-2 text-xs font-medium">Your organisations</p>
          <ul>
            {organisations.map((o) => (
              <li key={o.slug}>
                <Popover.Close asChild>
                  <Link
                    href={`/o/${o.slug}`}
                    aria-current={o.slug === current.slug ? "page" : undefined}
                    className="rounded-control text-ink hover:bg-ink/5 flex items-center gap-3 p-2 text-sm font-medium"
                  >
                    <OrgMark org={o} className="size-7 rounded-md text-xs" />
                    <span className="min-w-0 flex-1 truncate">{o.name}</span>
                    {o.slug === current.slug && <Check className="text-brand size-4" aria-hidden />}
                  </Link>
                </Popover.Close>
              </li>
            ))}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
