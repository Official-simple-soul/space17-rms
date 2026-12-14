import { NextResponse } from "next/server";
import { getOrganisation } from "@/features/organisations/repository";
import { getRequestOptions } from "@/features/requests/repository";
import { buildTemplate } from "@/features/requests/sheet";
import { getOrganisationContext } from "@/lib/auth/session";

/** A blank requests sheet with the person's departments and the categories as dropdowns. */
export async function GET(
  _: Request,
  { params }: RouteContext<"/o/[orgSlug]/requests/import/template">,
) {
  const { orgSlug } = await params;
  const { organisation, can } = await getOrganisationContext(orgSlug);
  if (!can("requests.create")) return new NextResponse("Not found", { status: 404 });
  const [options, details] = await Promise.all([
    getRequestOptions(organisation.id),
    getOrganisation(organisation.id),
  ]);
  const file = await buildTemplate(options, details.currency);
  return new NextResponse(file, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${orgSlug}-requests-template.xlsx"`,
      "Cache-Control": "private, no-store",
    },
  });
}
