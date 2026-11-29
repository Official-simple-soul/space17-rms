import { NextResponse } from "next/server";
import { getImportChoices } from "@/features/expenses/repository";
import { buildTemplate } from "@/features/expenses/sheet";
import { getOrganisation } from "@/features/organisations/repository";
import { getOrganisationContext } from "@/lib/auth/session";

/** A blank expenses sheet with the person's own categories and departments as dropdowns. */
export async function GET(
  _: Request,
  { params }: RouteContext<"/o/[orgSlug]/expenses/import/template">,
) {
  const { orgSlug } = await params;
  const { organisation, can } = await getOrganisationContext(orgSlug);
  if (!can("expenses.create")) return new NextResponse("Not found", { status: 404 });
  const [choices, details] = await Promise.all([
    getImportChoices(organisation.id),
    getOrganisation(organisation.id),
  ]);
  const file = await buildTemplate(choices, details.currency);
  return new NextResponse(file, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${orgSlug}-expenses-template.xlsx"`,
      "Cache-Control": "private, no-store",
    },
  });
}
