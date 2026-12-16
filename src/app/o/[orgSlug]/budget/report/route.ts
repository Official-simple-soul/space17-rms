import { receiptPaths } from "@/features/budgets/month-report";
import { monthWorkbook, monthZip } from "@/features/budgets/report-export";
import { getMonthReport } from "@/features/budgets/repository";
import { getOrganisation } from "@/features/organisations/repository";
import { getOrganisationContext } from "@/lib/auth/session";
import { readStoredFile } from "@/lib/files/storage";
import { todayIn } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

/** The monthly report for the funder: a workbook and every receipt, in one zip. */
export async function GET(
  request: Request,
  { params }: RouteContext<"/o/[orgSlug]/budget/report">,
) {
  const { orgSlug } = await params;
  const context = await getOrganisationContext(orgSlug);
  if (!context.can("budgets.manage")) return new Response("Not found", { status: 404 });
  const month = new URL(request.url).searchParams.get("month") ?? "";
  if (!/^\d{4}-\d{2}-01$/.test(month)) return new Response("Choose a month", { status: 400 });
  const [report, details] = await Promise.all([
    getMonthReport(context.organisation.id, month),
    getOrganisation(context.organisation.id),
  ]);
  const links = receiptPaths(report.expenses);
  const files = [...links.values()].flat();
  const { error } = await (
    await createClient()
  ).rpc("log_month_report_export", { p_org: details.id, p_month: month, p_files: files.length });
  if (error) return new Response("Not allowed", { status: 403 });
  const name = `${details.name} report ${month.slice(0, 7)}`.replace(/[^\w.-]+/g, "-");
  const workbook = await monthWorkbook(report, links, {
    organisation: details.name,
    preparedBy: context.session.name,
    preparedOn: todayIn(details.timezone),
  });
  return new Response(monthZip(`${name}.xlsx`, workbook, files, readStoredFile), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${name}.zip"`,
      "Cache-Control": "private, no-store",
    },
  });
}
