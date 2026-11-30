import { cn } from "@/lib/utils";

export type OrgSummary = { slug: string; name: string; logo_path: string | null };

/** The address of an organisation's logo; it changes with the file so browsers never show an old one. */
export const logoUrl = (org: OrgSummary) =>
  org.logo_path ? `/o/${org.slug}/logo?v=${org.logo_path.slice(-40, -4).replace(/-/g, "")}` : null;

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase() || "?";

/** The organisation's logo, or its initials when it has none. */
export function OrgMark({ org, className }: { org: OrgSummary; className?: string }) {
  const src = logoUrl(org);
  return src ? (
    // A small, private image served by the app; the image optimiser adds nothing here.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      className={cn("size-9 shrink-0 rounded-lg bg-white object-contain", className)}
    />
  ) : (
    <span
      aria-hidden
      className={cn(
        "bg-brand grid size-9 shrink-0 place-items-center rounded-lg text-sm font-semibold text-white",
        className,
      )}
    >
      {initials(org.name)}
    </span>
  );
}
