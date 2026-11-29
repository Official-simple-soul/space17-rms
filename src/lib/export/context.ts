import "server-only";
import { getOrganisation } from "@/features/organisations/repository";
import { getOrganisationContext } from "@/lib/auth/session";
import { formatDateTime } from "@/lib/format";
import type { Query } from "@/lib/server-page";
import { createClient } from "@/lib/supabase/server";

/** Who is downloading, checked the same way as the pages. Null when they may not export. */
export async function exportContext(slug: string) {
  const context = await getOrganisationContext(slug);
  if (!context.can("exports.create")) return null;
  const details = await getOrganisation(context.organisation.id);
  return { ...context, details };
}

export const queryOf = (request: Request): Query =>
  Object.fromEntries(new URL(request.url).searchParams);

/** Records the download in the audit log; the file is only sent once this succeeds. */
export async function logExport(orgId: string, kind: string, rows: number, filters: Query) {
  const { error } = await (
    await createClient()
  ).rpc("log_export", { p_org: orgId, p_kind: kind, p_rows: rows, p_filters: filters });
  return !error;
}

export const stamp = (name: string, timezone: string) => [
  ["Exported by", name] as [string, string],
  ["Exported at", formatDateTime(new Date(), timezone)] as [string, string],
];
