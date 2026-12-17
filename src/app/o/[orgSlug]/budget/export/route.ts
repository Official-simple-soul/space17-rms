import { budgetWorkbook } from "@/features/budgets/export";
import { getBudget } from "@/features/budgets/repository";
import { listDepartments } from "@/features/departments/repository";
import { getOrganisation } from "@/features/organisations/repository";
import { getOrganisationContext } from "@/lib/auth/session";
import { download, XLSX } from "@/lib/export/xlsx";
import { todayIn } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

/** The month's budget as an Excel file to send to the funder. */
export async function GET(
  request: Request,
  { params }: RouteContext<"/o/[orgSlug]/budget/export">,
) {
  const { orgSlug } = await params;
  const context = await getOrganisationContext(orgSlug);
  if (!context.can("budgets.manage")) return new Response("Not found", { status: 404 });
  const wanted = new URL(request.url).searchParams.get("month") ?? "";
  if (!/^\d{4}-\d{2}-01$/.test(wanted)) return new Response("Choose a month", { status: 400 });
  const [budget, details, units] = await Promise.all([
    getBudget(context.organisation.id, wanted),
    getOrganisation(context.organisation.id),
    listDepartments(context.organisation.id),
  ]);
  const { file, rows } = await budgetWorkbook(budget, {
    organisation: details.name,
    preparedBy: context.session.name,
    preparedOn: todayIn(details.timezone),
    units: units.filter((u) => u.in_budget).map((u) => u.name),
  });
  const { error } = await (
    await createClient()
  ).rpc("log_budget_export", { p_org: details.id, p_month: budget.month, p_rows: rows });
  if (error) return new Response("Not allowed", { status: 403 });
  return download(file, `${details.name} budget ${budget.month.slice(0, 7)}.xlsx`, XLSX);
}
