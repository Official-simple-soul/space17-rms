import { reportPdf, reportWorkbook } from "@/features/reports/export";
import { getReport } from "@/features/reports/repository";
import { exportContext, logExport } from "@/lib/export/context";
import { readStoredFile } from "@/lib/files/storage";
import { download, XLSX } from "@/lib/export/xlsx";

/** A monthly report as Excel (?format=xlsx) or PDF (?format=pdf). */
export async function GET(
  request: Request,
  { params }: RouteContext<"/o/[orgSlug]/reports/[reportId]/export">,
) {
  const { orgSlug, reportId } = await params;
  const context = await exportContext(orgSlug);
  const report = context && (await getReport(context.organisation.id, reportId));
  if (!context || !report) return new Response("Not found", { status: 404 });
  const pdf = new URL(request.url).searchParams.get("format") === "pdf";
  if (
    !(await logExport(
      context.organisation.id,
      pdf ? "report_pdf" : "report_xlsx",
      report.lines.length,
      { report: report.id },
    ))
  )
    return new Response("Not allowed", { status: 403 });
  const { name, timezone } = context.details;
  const file = `${report.department.name}-${report.month.slice(0, 7)}`;
  return pdf
    ? download(
        await reportPdf(
          report,
          name,
          context.session.name,
          timezone,
          context.details.logo_path ? await readStoredFile(context.details.logo_path) : null,
        ),
        `${file}.pdf`,
        "application/pdf",
      )
    : download(
        await reportWorkbook(report, name, context.session.name, timezone),
        `${file}.xlsx`,
        XLSX,
      );
}
