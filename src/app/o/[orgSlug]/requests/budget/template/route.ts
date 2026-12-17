import { NextResponse } from "next/server";
import { getOrganisation } from "@/features/organisations/repository";
import { getRequestOptions } from "@/features/requests/repository";
import { buildBudgetTemplate } from "@/features/requests/sheet";
import { getOrganisationContext } from "@/lib/auth/session";

/** A blank monthly budget sheet for one of the person's units. */
export async function GET(
  request: Request,
  { params }: RouteContext<"/o/[orgSlug]/requests/budget/template">,
) {
  const { orgSlug } = await params;
  const { organisation, can } = await getOrganisationContext(orgSlug);
  if (!can("requests.create")) return new NextResponse("Not found", { status: 404 });
  const [options, details] = await Promise.all([
    getRequestOptions(organisation.id),
    getOrganisation(organisation.id),
  ]);
  const wanted = new URL(request.url).searchParams.get("unit");
  const units = options.departments.filter((d) => d.in_budget);
  const unit = units.find((d) => d.id === wanted) ?? units[0];
  if (!unit) return new NextResponse("Not found", { status: 404 });
  const file = await buildBudgetTemplate(unit.name, details.currency);
  const name = `${unit.name} budget template`.replace(/[^\w.-]+/g, "-");
  return new NextResponse(file, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${name}.xlsx"`,
      "Cache-Control": "private, no-store",
    },
  });
}
