import "server-only";
import ExcelJS from "exceljs";
import { formatDate, formatMonth } from "@/lib/format";
import { lineAmount, stageOf, STAGES, summarise, type Budget, type BudgetItem } from "./schema";

/** Cells that start like a formula are written as text, so a spreadsheet never runs them. */
const safe = (value: string | null) => (value && /^[=+\-@\t\r]/.test(value) ? `'${value}` : value);
const MONEY = "#,##0.00";
const INK = "FF1F2937";
const MUTED = "FF6B7280";
const BAND = "FFF3F5F8";
const RULE = "FFD5DAE1";
const thin = { style: "thin" as const, color: { argb: RULE } };
const HEAD: Partial<ExcelJS.Style> = {
  font: { bold: true, color: { argb: "FFFFFFFF" } },
  fill: { type: "pattern", pattern: "solid", fgColor: { argb: INK } },
  alignment: { vertical: "middle", wrapText: true },
  border: { top: thin, bottom: thin, left: thin, right: thin },
};
/** The remark a budget upload gives an item when the unit wrote none. */
const NO_REMARK = "Budget item";

/** A tab name Excel accepts: no []:*?/\, at most 31 characters, and unique in the file. */
export function tabName(name: string, taken: Set<string>) {
  const base =
    name
      .replace(/[[\]:*?/\\]/g, " ")
      .replace(/\s+/g, " ")
      .trim() || "Unit";
  let tab = base.slice(0, 31);
  for (let n = 2; taken.has(tab.toLowerCase()); n++)
    tab = `${base.slice(0, 31 - ` (${n})`.length)} (${n})`;
  taken.add(tab.toLowerCase());
  return tab;
}

/** The organisation, the title and a line under it, as the top of every tab. */
function letterhead(sheet: ExcelJS.Worksheet, width: number, lines: [string, string, string]) {
  const [org, title, sub] = lines;
  sheet.addRow([safe(org)]).font = { bold: true, size: 16, color: { argb: INK } };
  sheet.addRow([title]).font = { bold: true, size: 13, color: { argb: INK } };
  sheet.addRow([sub]).font = { size: 10, color: { argb: MUTED } };
  for (const r of [1, 2, 3]) sheet.mergeCells(r, 1, r, width);
  sheet.getRow(1).height = 24;
  sheet.addRow([]);
}

function printSetup(sheet: ExcelJS.Worksheet, orientation: "portrait" | "landscape", head: number) {
  sheet.pageSetup = {
    paperSize: 9, // A4
    orientation,
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    printTitlesRow: `${head}:${head}`,
    margins: { left: 0.5, right: 0.5, top: 0.6, bottom: 0.6, header: 0.3, footer: 0.3 },
  };
  sheet.headerFooter.oddFooter = "&L&8&A&R&8Page &P of &N";
}

function band(row: ExcelJS.Row, odd: boolean, width: number) {
  for (let c = 1; c <= width; c++) {
    const cell = row.getCell(c);
    cell.border = { bottom: thin };
    if (odd) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BAND } };
  }
}

function totalRow(row: ExcelJS.Row, width: number) {
  row.font = { bold: true };
  for (let c = 1; c <= width; c++)
    row.getCell(c).border = {
      top: { style: "thin", color: { argb: INK } },
      bottom: { style: "double", color: { argb: INK } },
    };
}

/**
 * The budget a funder receives. A summary of every unit, with a place to sign, then one tab per
 * unit listing its items. Items taken out (rejected or withdrawn) are left out; those still being
 * decided are marked.
 */
export async function budgetWorkbook(
  budget: Budget,
  info: { organisation: string; preparedBy: string; preparedOn: string },
) {
  const { departments, totals } = summarise(budget.items);
  const units = departments.filter((d) => d.items > 0);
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
  const head = summary.addRow([
    "S/N",
    "Unit",
    "Items",
    `Approved (${cur})`,
    `Awaiting approval (${cur})`,
    `Total (${cur})`,
  ]);
  head.height = 30;
  head.eachCell((c) => (c.style = HEAD));
  const first = head.number + 1;
  units.forEach((u, i) => {
    const row = summary.addRow([
      i + 1,
      safe(u.department),
      u.items,
      u.approved / 100,
      u.waiting / 100,
      u.total / 100,
    ]);
    row.getCell(2).value = { text: u.department, hyperlink: `#'${tabs.get(u.department)}'!A1` };
    row.getCell(2).font = { color: { argb: "FF1D4ED8" }, underline: true };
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

  const notes = [
    totals.waiting > 0 &&
      "Items awaiting approval are included at the amount asked and may still change.",
    totals.added > 0 &&
      `${totals.added} item${totals.added === 1 ? " was" : "s were"} added after the budget was first sent.`,
    "Each unit's items are listed on its own tab. Click a unit's name to open it.",
  ].filter((n): n is string => Boolean(n));
  summary.addRow([]);
  for (const n of notes) {
    const row = summary.addRow(["", n]);
    row.font = { italic: true, size: 9, color: { argb: MUTED } };
    summary.mergeCells(row.number, 2, row.number, 6);
  }

  summary.addRow([]);
  summary.addRow([]);
  const sign = summary.addRow(["", "Prepared by", "", "Approved by (Executive Director)"]);
  sign.font = { bold: true, size: 10 };
  summary.mergeCells(sign.number, 4, sign.number, 6);
  for (const label of ["Name", "Signature", "Date"]) {
    summary.addRow([]);
    const row = summary.addRow(["", label === "Name" ? safe(info.preparedBy) : "", "", ""]);
    row.height = 22;
    for (const c of [2, 4, 5, 6])
      row.getCell(c).border = { bottom: { style: "thin", color: { argb: MUTED } } };
    summary.mergeCells(row.number, 4, row.number, 6);
    const caption = summary.addRow(["", label, "", label]);
    caption.font = { size: 8, color: { argb: MUTED } };
    summary.mergeCells(caption.number, 4, caption.number, 6);
  }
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
    const header = sheet.addRow([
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
    header.height = 32;
    header.eachCell((c) => (c.style = HEAD));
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
