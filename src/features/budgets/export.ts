import "server-only";
import ExcelJS from "exceljs";
import { formatDate, formatMonth } from "@/lib/format";
import { lineAmount, stageOf, STAGES, summarise, type Budget, type BudgetItem } from "./schema";
import {
  band,
  emptyRow,
  heading,
  INK,
  letterhead,
  LINK,
  MONEY,
  notes,
  printSetup,
  safe,
  signOff,
  tabName,
  totalRow,
} from "./sheet-style";

export { tabName } from "./sheet-style";

/** The remark a budget upload gives an item when the unit wrote none. */
const NO_REMARK = "Budget item";

/**
 * The budget a funder receives. A summary of every unit, with a place to sign, then one tab per
 * unit listing its items. Every active unit is there, even with nothing in this month's budget.
 * Items taken out (rejected or withdrawn) are left out; those still being decided are marked.
 */
export async function budgetWorkbook(
  budget: Budget,
  info: { organisation: string; preparedBy: string; preparedOn: string; units?: string[] },
) {
  const { departments, totals } = summarise(budget.items);
  const listed = departments.filter((d) => d.items > 0);
  const empty = (info.units ?? [])
    .filter((name) => !listed.some((d) => d.department === name))
    .sort((a, b) => a.localeCompare(b))
    .map((department) => ({ department, items: 0, approved: 0, waiting: 0, total: 0 }));
  const units = [...listed, ...empty];
  const month = formatMonth(budget.month);
  const cur = budget.currency;
  const last = budget.sends.at(-1);
  const prepared = `Prepared by ${info.preparedBy} on ${formatDate(info.preparedOn)}${
    last ? ` · Marked as sent on ${formatDate(last.sent_at)}` : ""
  }`;
  const book = new ExcelJS.Workbook();
  book.creator = "space17 RMS";
  book.created = new Date();
  book.title = `${info.organisation} budget for ${month}`;

  const taken = new Set(["summary"]);
  const tabs = new Map(units.map((u) => [u.department, tabName(u.department, taken)]));

  // Summary ----------------------------------------------------------------------------------
  const summary = book.addWorksheet("Summary", {
    views: [{ showGridLines: false }],
    properties: { tabColor: { argb: INK } },
  });
  summary.columns = [
    { width: 6 },
    { width: 36 },
    { width: 9 },
    { width: 18 },
    { width: 20 },
    { width: 18 },
  ];
  letterhead(summary, 6, [info.organisation, `Monthly budget · ${month}`, safe(prepared) ?? ""]);
  const head = heading(summary, [
    "S/N",
    "Unit",
    "Items",
    `Approved (${cur})`,
    `Awaiting approval (${cur})`,
    `Total (${cur})`,
  ]);
  const first = head.number + 1;
  units.forEach((u, i) => {
    const row = summary.addRow([
      i + 1,
      null,
      u.items,
      u.approved / 100,
      u.waiting / 100,
      u.total / 100,
    ]);
    row.getCell(2).value = { text: u.department, hyperlink: `#'${tabs.get(u.department)}'!A1` };
    row.getCell(2).font = { color: { argb: LINK }, underline: true };
    row.getCell(1).alignment = { horizontal: "center" };
    band(row, i % 2 === 1, 6);
  });
  const lastRow = first + units.length - 1;
  const sum = (col: string, result: number) =>
    units.length ? { formula: `SUM(${col}${first}:${col}${lastRow})`, result } : result;
  const total = summary.addRow([
    "",
    "Total",
    sum("C", totals.items),
    sum("D", totals.approved / 100),
    sum("E", totals.waiting / 100),
    sum("F", totals.total / 100),
  ]);
  totalRow(total, 6);
  for (const col of [4, 5, 6]) summary.getColumn(col).numFmt = MONEY;
  notes(
    summary,
    6,
    [
      totals.waiting > 0 &&
        "Items awaiting approval are included at the amount asked and may still change.",
      totals.added > 0 &&
        `${totals.added} item${totals.added === 1 ? " was" : "s were"} added after the budget was first sent.`,
      "Each unit's items are listed on its own tab. Click a unit's name to open it.",
    ].filter((n): n is string => Boolean(n)),
  );
  signOff(summary, 6, 4, info.preparedBy, "Director of Child Development");
  printSetup(summary, "portrait", head.number);

  // One tab per unit -------------------------------------------------------------------------
  let rows = 0;
  for (const unit of units) {
    const items = budget.items.filter(
      (i) =>
        (i.department ?? "No department") === unit.department && stageOf(i.status) !== "dropped",
    );
    const sheet = book.addWorksheet(tabs.get(unit.department)!, {
      views: [{ showGridLines: false, state: "frozen", ySplit: 5 }],
    });
    sheet.columns = [
      { width: 6 },
      { width: 16 },
      { width: 40 },
      { width: 9 },
      { width: 16 },
      { width: 17 },
      { width: 36 },
      { width: 20 },
      { width: 14 },
    ];
    letterhead(sheet, 9, [
      info.organisation,
      `${unit.department} · Budget for ${month}`,
      safe(prepared) ?? "",
    ]);
    const header = heading(sheet, [
      "S/N",
      "Ref",
      "Item",
      "Qty",
      `Unit cost (${cur})`,
      `Total cost (${cur})`,
      "Remark",
      "Status",
      "Added after sending",
    ]);
    const start = header.number + 1;
    let n = 0;
    for (const item of items) {
      for (const line of item.lines) {
        n += 1;
        const row = sheet.addRow([
          n,
          safe(item.number),
          safe(describe(item, line)),
          line.quantity,
          line.unit_price_minor / 100,
          lineAmount(item, line) / 100,
          item.purpose === NO_REMARK ? null : safe(item.purpose),
          STAGES[stageOf(item.status)],
          item.added_after_budget ? "Yes" : null,
        ]);
        row.alignment = { vertical: "top", wrapText: true };
        for (const c of [1, 4, 9])
          row.getCell(c).alignment = { horizontal: "center", vertical: "top" };
        band(row, n % 2 === 0, 9);
      }
    }
    if (!n) emptyRow(sheet, 9, "Nothing in this month's budget.");
    rows += n;
    const end = sheet.addRow([
      "",
      "",
      "Total",
      "",
      "",
      n ? { formula: `SUM(F${start}:F${start + n - 1})`, result: unit.total / 100 } : 0,
    ]);
    totalRow(end, 9);
    for (const col of [5, 6]) sheet.getColumn(col).numFmt = MONEY;
    printSetup(sheet, "landscape", header.number);
  }

  return { file: Buffer.from(await book.xlsx.writeBuffer()), rows };
}

/** The line's name, with the item's title in front when an item has several lines. */
function describe(item: BudgetItem, line: BudgetItem["lines"][number]) {
  const several = item.lines.length > 1 || line.description !== item.title;
  return several ? `${item.title}: ${line.description}` : item.title;
}
