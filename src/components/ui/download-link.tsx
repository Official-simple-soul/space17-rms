import { Download, type LucideIcon } from "lucide-react";
import { buttonStyles } from "./button";

/** A plain link that downloads a file built on the server. */
export function DownloadLink({
  href,
  icon: Icon = Download,
  children,
}: {
  href: string;
  icon?: LucideIcon;
  children: React.ReactNode;
}) {
  return (
    <a href={href} download className={buttonStyles({ variant: "outline" })}>
      <Icon className="size-4" aria-hidden />
      {children}
    </a>
  );
}

/** The page's own filters, passed on to its download. */
export function queryString(query: Record<string, string | string[] | undefined>) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query))
    if (typeof v === "string" && v && k !== "page") params.set(k, v);
  const s = params.toString();
  return s ? `?${s}` : "";
}
