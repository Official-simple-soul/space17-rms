import { listPayments } from "@/features/payments/repository";
import { METHODS } from "@/features/payments/schema";
import { exportContext, logExport, queryOf, stamp } from "@/lib/export/context";
import { download, sheet, workbook, XLSX } from "@/lib/export/xlsx";
import { todayIn } from "@/lib/format";

/** Payment history as Excel, with the filters on screen. */
export async function GET(
  request: Request,
  { params }: RouteContext<"/o/[orgSlug]/payments/export">,
) {
  const { orgSlug } = await params;
  const context = await exportContext(orgSlug);
  if (!context) return new Response("Not found", { status: 404 });
  const query = queryOf(request);
  const { rows } = await listPayments(context.organisation.id, query, { all: true });
  if (!(await logExport(context.organisation.id, "payments", rows.length, query)))
    return new Response("Not allowed", { status: 403 });
  type Row = (typeof rows)[number];
  const file = await workbook(
    [
      sheet<Row>({
        name: "Payments",
        rows,
        columns: [
          { header: "Payment", value: (r) => r.number },
          { header: "Date", value: (r) => r.paidOn, date: true },
          { header: "For", value: (r) => r.request, width: 40 },
          { header: "Paid to", value: (r) => r.payee },
          { header: `Amount (${context.details.currency})`, value: (r) => r.amount, money: true },
          { header: "Method", value: (r) => METHODS[r.method] },
          { header: "Status", value: (r) => r.state },
        ],
      }),
    ],
    {
      title: `${context.details.name}: payments`,
      lines: [
        ...stamp(context.session.name, context.details.timezone),
        ["Rows", String(rows.length)],
      ],
    },
  );
  return download(file, `payments-${todayIn(context.details.timezone)}.xlsx`, XLSX);
}
