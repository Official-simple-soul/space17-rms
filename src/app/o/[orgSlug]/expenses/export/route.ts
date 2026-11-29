import { EVIDENCE, FLAGS, FUNDING, STATUSES } from "@/features/expenses/schema";
import { listExpenses, type ExpenseView } from "@/features/expenses/repository";
import { exportContext, logExport, queryOf, stamp } from "@/lib/export/context";
import { download, sheet, workbook, XLSX } from "@/lib/export/xlsx";
import { todayIn } from "@/lib/format";

/** The expenses list as Excel, with the filters on screen. */
export async function GET(
  request: Request,
  { params }: RouteContext<"/o/[orgSlug]/expenses/export">,
) {
  const { orgSlug } = await params;
  const context = await exportContext(orgSlug);
  if (!context) return new Response("Not found", { status: 404 });
  const query = queryOf(request);
  const view: ExpenseView = query.tab === "inbox" || query.tab === "all" ? query.tab : "mine";
  const { rows } = await listExpenses(context.organisation.id, view, query, { all: true });
  if (!(await logExport(context.organisation.id, "expenses", rows.length, query)))
    return new Response("Not allowed", { status: 403 });
  type Row = (typeof rows)[number];
  const file = await workbook(
    [
      sheet<Row>({
        name: "Expenses",
        rows,
        columns: [
          { header: "Date", value: (r) => r.date, date: true },
          { header: "What it was for", value: (r) => r.description, width: 36 },
          { header: "Seller", value: (r) => r.seller },
          { header: "Category", value: (r) => r.category },
          { header: "Department", value: (r) => r.department },
          { header: "Entered by", value: (r) => r.by },
          { header: `Amount (${context.details.currency})`, value: (r) => r.amount, money: true },
          { header: "Paid with", value: (r) => FUNDING[r.funding] },
          { header: "Receipt", value: (r) => EVIDENCE[r.evidence] },
          { header: "Status", value: (r) => STATUSES[r.status] },
          { header: "Check", value: (r) => r.flags.map((f) => FLAGS[f]).join(", ") },
        ],
      }),
    ],
    {
      title: `${context.details.name}: expenses`,
      lines: [
        ...stamp(context.session.name, context.details.timezone),
        ["Rows", String(rows.length)],
      ],
    },
  );
  return download(file, `expenses-${todayIn(context.details.timezone)}.xlsx`, XLSX);
}
