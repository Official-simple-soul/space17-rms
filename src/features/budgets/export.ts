import "server-only";
import ExcelJS from "exceljs";
import { PROVISIONS } from "@/features/requests/schema";
import { formatDate, formatMonth } from "@/lib/format";
import { lineAmount, stageOf, STAGES, summarise, type Budget } from "./schema";

/** Cells that start like a formula are written as text, so a spreadsheet never runs them. */
const safe = (value: string | null) => (value && /^[=+\-@\t\r]/.test(value) ? `'${value}` : value);
const MONEY = "#,##0.00";
const HEAD: Partial<ExcelJS.Style> = {
  font: { bold: true, color: { argb: "FFFFFFFF" } },
  fill: { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F2937" } },
  alignment: { vertical: "middle", wrapText: true },
};

/**
 * The budget a funder receives: a summary per unit, then every item line by line.
 * Items taken out (rejected or withdrawn) are left out; those still being decided are marked.
 */
export async function budgetWorkbook(
  budget: Budget,
  info: { organisation: string; preparedBy: string; preparedOn: string },
) {
  const { departments, totals } = summarise(budget.items);
  const month = formatMonth(budget.month);
  const cur = budget.currency;
  const book = new ExcelJS.Workbook();
  book.creator = "space17 RMS";
  book.created = new Date();

  // Summary ----------------------------------------------------------------------------------
  const summary = book.addWorksheet("Summary", { views: [{ showGridLines: false }] });
  summary.columns = [{ width: 34 }, { width: 10 }, { width: 18 }, { width: 22 }, { width: 18 }];
  summary.addRow([safe(info.organisation)]).font = { bold: true, size: 16 };
  summary.addRow([`Budget for ${month}`]).font = { bold: true, size: 13 };
  summary.addRow([`Prepared by ${safe(info.preparedBy)} on ${formatDate(info.preparedOn)}`]);
  const last = budget.sends.at(-1);
  if (last) summary.addRow([`Marked as sent on ${formatDate(last.sent_at)} by ${safe(last.by)}`]);
  if (totals.waiting > 0)
    summary.addRow([
      `Includes items still waiting for approval, at the amount asked (${cur} ${(totals.waiting / 100).toLocaleString("en-NG", { minimumFractionDigits: 2 })}).`,
    ]).font = { italic: true };
  summary.addRow([]);
  const head = summary.addRow([
    "Unit",
    "Items",
    `Approved (${cur})`,
    `Waiting for approval (${cur})`,
    `Total (${cur})`,
  ]);
  head.eachCell((c) => (c.style = HEAD));
  for (const d of departments)
    summary.addRow([safe(d.department), d.items, d.approved / 100, d.waiting / 100, d.total / 100]);
  const total = summary.addRow([
    "Total",
    totals.items,
    totals.approved / 100,
    totals.waiting / 100,
    totals.total / 100,
  ]);
  total.font = { bold: true };
  total.eachCell((c) => (c.border = { top: { style: "thin" }, bottom: { style: "double" } }));
  for (const col of [3, 4, 5]) summary.getColumn(col).numFmt = MONEY;

  // Items ------------------------------------------------------------------------------------
  const items = book.addWorksheet("Items", { views: [{ state: "frozen", ySplit: 1 }] });
  items.columns = [
    { header: "Unit", width: 22 },
    { header: "Ref", width: 12 },
    { header: "Item", width: 34 },
    { header: "Why it's needed", width: 40 },
    { header: "Category", width: 18 },
    { header: "How", width: 18 },
    { header: "Quantity", width: 10 },
    { header: `Unit cost (${cur})`, width: 16, style: { numFmt: MONEY } },
    { header: `Amount (${cur})`, width: 16, style: { numFmt: MONEY } },
    { header: "Status", width: 22 },
    { header: "Needed by", width: 13, style: { numFmt: "dd/mm/yyyy" } },
    { header: "Preferred supplier", width: 22 },
    { header: "Requested by", width: 22 },
    { header: "Added after sending", width: 12 },
  ];
  items.getRow(1).eachCell((c) => (c.style = HEAD));
  let rows = 0;
  for (const item of budget.items) {
    const stage = stageOf(item.status);
    if (stage === "dropped") continue;
    for (const line of item.lines) {
      const several = item.lines.length > 1 || line.description !== item.title;
      items.addRow([
        safe(item.department ?? "No department"),
        safe(item.number),
        safe(several ? `${item.title}: ${line.description}` : item.title),
        safe(item.purpose),
        safe(item.category),
        item.provision ? PROVISIONS[item.provision].label : null,
        line.quantity,
        line.unit_price_minor / 100,
        lineAmount(item, line) / 100,
        STAGES[stage],
        item.needed_by ? new Date(`${item.needed_by}T00:00:00Z`) : null,
        safe(item.supplier),
        safe(item.requester),
        item.added_after_budget ? "Yes" : null,
      ]);
      rows += 1;
    }
  }
  items.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: 14 } };
  const end = items.addRow([]);
  end.getCell(8).value = "Total";
  end.getCell(9).value = { formula: `SUM(I2:I${rows + 1})`, result: totals.total / 100 };
  end.font = { bold: true };

  return { file: Buffer.from(await book.xlsx.writeBuffer()), rows };
}
