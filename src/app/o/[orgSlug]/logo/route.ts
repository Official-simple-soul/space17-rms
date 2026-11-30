import { getOrganisationContext } from "@/lib/auth/session";
import { readStoredFile } from "@/lib/files/storage";

/** The organisation's logo, for its members only. The link changes whenever the logo does. */
export async function GET(_: Request, { params }: RouteContext<"/o/[orgSlug]/logo">) {
  const { organisation } = await getOrganisationContext((await params).orgSlug);
  const bytes = organisation.logo_path && (await readStoredFile(organisation.logo_path));
  if (!bytes) return new Response("Not found", { status: 404 });
  return new Response(bytes, {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "private, max-age=604800, immutable",
    },
  });
}
