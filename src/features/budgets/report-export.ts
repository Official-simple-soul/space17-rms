import "server-only";
import ExcelJS from "exceljs";
import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { FUNDING } from "@/features/expenses/schema";
import { formatDate, formatMonth } from "@/lib/format";
import {
  changeOf,
  notesOf,
  receiptPaths,
  reportStatusOf,
  spentOf,
  type MonthReport,
} from "./month-report";

/** Cells that start like a formula are written as text, so a spreadsheet never runs them. */
const safe = (value: string | null) => (value && /^[=+\-@\t\r]/.test(value) ? `'${value}` : value);
const MONEY = "#,##0.00";
const HEAD: Partial<ExcelJS.Style> = {
  font: { bold: true, color: { argb: "FFFFFFFF" } },
  fill: { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F2937" } },
  alignment: { vertical: "middle", wrapText: true },
};
const naira = (minor: number | null) => (minor === null ? null : minor / 100);

type Column = { header: string; width: number; money?: boolean; date?: boolean };

function table(book: ExcelJS.Workbook, name: string, columns: Column[]) {
  const ws = book.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = columns.map((c) => ({
    header: c.header,
    width: c.width,
    style: c.money ? { numFmt: MONEY } : c.date ? { numFmt: "dd/mm/yyyy" } : {},
  }));
  ws.getRow(1).eachCell((c) => (c.style = HEAD));
  ws.getRow(1).height = 30;
  return ws;
}

/** The workbook in the monthly report: money per unit, budget against actual, changes, expenses, notes. */
export async function monthWorkbook(
  report: MonthReport,
  links: ReturnType<typeof receiptPaths>,
  info: { organisation: string; preparedBy: string; preparedOn: string },
) {
  const cur = report.currency;
  const book = new ExcelJS.Workbook();
  book.creator = "space17 RMS";
  book.created = new Date();

  // Summary ----------------------------------------------------------------------------------
  const summary = book.addWorksheet("Summary", { views: [{ showGridLines: false }] });
  summary.columns = [
    { width: 26 },
    { width: 20 },
    { width: 16 },
    { width: 16 },
    { width: 16 },
    { width: 16 },
    { width: 16 },
    { width: 18 },
  ];
  summary.addRow([safe(info.organisation)]).font = { bold: true, size: 16 };
  summary.addRow([`Monthly report for ${formatMonth(report.month)}`]).font = {
    bold: true,
    size: 13,
  };
  summary.addRow([`Prepared by ${safe(info.preparedBy)} on ${formatDate(info.preparedOn)}`]);
  const approved = report.units.filter((u) => u.report?.status === "approved").length;
  const withReceipt = report.expenses.filter((e) => e.evidence !== "missing").length;
  summary.addRow([
    `${approved} of ${report.units.length} units' reports approved · ${
      report.expenses.length ? Math.floor((withReceipt / report.expenses.length) * 100) : 100
    }% of expenses have a receipt or voucher`,
  ]);
  summary.addRow([]);
  const head = summary.addRow([
    "Unit",
    "Report",
    `Budget (${cur})`,
    `Brought forward (${cur})`,
    `Given (${cur})`,
    `Spent (${cur})`,
    `Given back (${cur})`,
    `Carried forward (${cur})`,
  ]);
  head.eachCell((c) => (c.style = HEAD));
  head.height = 30;
  const first = head.number + 1;
  for (const u of report.units)
    summary.addRow([
      safe(u.department),
      reportStatusOf(u),
      naira(u.budget_minor),
      naira(u.brought_forward_minor),
      naira(u.released_minor),
      naira(spentOf(u)),
      naira(u.given_back_minor),
      naira(u.carried_forward_minor),
    ]);
  const last = summary.lastRow!.number;
  const total = summary.addRow(["Total", null]);
  for (const col of ["C", "D", "E", "F", "G", "H"]) {
    const sum = report.units.reduce((n, u) => {
      const value = {
        C: u.budget_minor,
        D: u.brought_forward_minor,
        E: u.released_minor,
        F: spentOf(u),
        G: u.given_back_minor,
        H: u.carried_forward_minor,
      }[col]!;
      return n + value;
    }, 0);
    total.getCell(col).value = {
      formula: `SUM(${col}${first}:${col}${Math.max(last, first)})`,
      result: sum / 100,
    };
  }
  total.font = { bold: true };
  total.eachCell((c) => (c.border = { top: { style: "thin" }, bottom: { style: "double" } }));
  for (const col of [3, 4, 5, 6, 7, 8]) summary.getColumn(col).numFmt = MONEY;
  summary.addRow([]);
  summary.addRow([
    "Carried forward = brought forward + given − spent − given back. It is next month's brought forward.",
  ]).font = { italic: true, color: { argb: "FF6B7280" } };

  // Budget vs Actual -------------------------------------------------------------------------
  const bva = table(book, "Budget vs Actual", [
    { header: "Unit", width: 22 },
    { header: "Budget line", width: 24 },
    { header: `Budgeted (${cur})`, width: 16, money: true },
    { header: `Spent (${cur})`, width: 16, money: true },
    { header: `Difference (${cur})`, width: 16, money: true },
    { header: "Difference %", width: 13 },
    { header: `Needs a reason (over ${report.variance_pct}%)`, width: 16 },
    { header: "Reason", width: 50 },
  ]);
  for (const u of report.units)
    for (const v of u.variances)
      bva.addRow([
        safe(u.department),
        safe(v.category),
        naira(v.budgeted_minor),
        naira(v.spent_minor),
        naira(v.spent_minor - v.budgeted_minor),
        v.budgeted_minor
          ? `${Math.round(((v.spent_minor - v.budgeted_minor) / v.budgeted_minor) * 100)}%`
          : "Not budgeted",
        v.flagged ? "Yes" : null,
        safe(v.note ?? (v.flagged ? "No reason given yet" : null)),
      ]);
  bva.getColumn(8).alignment = { wrapText: true, vertical: "top" };

  // Changes to the budget ---------------------------------------------------------------------
  const changes = table(book, "Changes to budget", [
    { header: "Unit", width: 22 },
    { header: "Ref", width: 16 },
    { header: "Item", width: 32 },
    { header: "What changed", width: 28 },
    { header: `Asked (${cur})`, width: 16, money: true },
    { header: `Approved (${cur})`, width: 16, money: true },
    { header: `Given back (${cur})`, width: 16, money: true },
    { header: "Reason", width: 50 },
  ]);
  for (const c of report.changes)
    changes.addRow([
      safe(c.department),
      safe(c.number),
      safe(c.title),
      changeOf(c),
      naira(c.asked_minor),
      naira(c.approved_minor),
      naira(c.refund_minor),
      safe(c.reason),
    ]);
  changes.getColumn(8).alignment = { wrapText: true, vertical: "top" };

  // Expenses ----------------------------------------------------------------------------------
  const expenses = table(book, "Expenses", [
    { header: "Date", width: 12, date: true },
    { header: "Unit", width: 20 },
    { header: "Budget line", width: 20 },
    { header: "What it was for", width: 34 },
    { header: "Seller", width: 22 },
    { header: `Amount (${cur})`, width: 15, money: true },
    { header: "Paid with", width: 17 },
    { header: "Receipt", width: 20 },
    { header: "Files", width: 7 },
    { header: "Why no receipt", width: 30 },
    { header: "Request", width: 16 },
    { header: "Entered by", width: 20 },
  ]);
  for (const e of report.expenses) {
    const files = links.get(e.id) ?? [];
    const label =
      e.receipt_kind === "voucher" && e.voucher_number
        ? `Voucher No. ${e.voucher_number}`
        : e.evidence === "missing"
          ? "No receipt"
          : "Receipt";
    const row = expenses.addRow([
      new Date(`${e.date}T00:00:00Z`),
      safe(e.department),
      safe(e.category),
      safe(e.description),
      safe(e.seller),
      naira(e.total_minor),
      FUNDING[e.funding],
      label,
      files.length || null,
      safe(e.no_receipt_reason),
      safe(e.request),
      safe(e.by),
    ]);
    if (files.length) {
      row.getCell(8).value = { text: `${label} (open)`, hyperlink: files[0].path };
      row.getCell(8).font = { color: { argb: "FF1D4ED8" }, underline: true };
    }
  }
  const endRow = expenses.addRow([]);
  endRow.getCell(5).value = "Total";
  endRow.getCell(6).value = {
    formula: `SUM(F2:F${report.expenses.length + 1})`,
    result: report.expenses.reduce((n, e) => n + e.total_minor, 0) / 100,
  };
  endRow.font = { bold: true };
  expenses.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: 12 } };

  // Notes ------------------------------------------------------------------------------------
  const notes = book.addWorksheet("Notes");
  notes.getColumn(1).width = 110;
  notes.addRow(["Notes"]).font = { bold: true, size: 13 };
  const list = notesOf(report);
  for (const n of list.length ? list : ["Nothing to note."]) notes.addRow([safe(n)]);
  notes.addRow([]);
  notes.addRow([
    "Receipts are in the Receipts folder next to this file, by unit. Keep them together so the links on the Expenses sheet open.",
  ]).font = { italic: true, color: { argb: "FF6B7280" } };

  return Buffer.from(await book.xlsx.writeBuffer());
}

/**
 * The zip, streamed: the workbook first, then each receipt as it is read from storage, so a month of
 * photos never sits in memory at once. A file that can't be read is replaced by a short note.
 */
export function monthZip(
  workbookName: string,
  workbook: Uint8Array,
  files: { path: string; source: string }[],
  read: (source: string) => Promise<Uint8Array | null>,
) {
  let zip: Zip;
  let next = 0;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      zip = new Zip((error, chunk, final) => {
        if (error) return controller.error(error);
        controller.enqueue(chunk);
        if (final) controller.close();
      });
      const book = new ZipDeflate(workbookName, { level: 6 });
      zip.add(book);
      book.push(workbook, true);
    },
    async pull() {
      if (next >= files.length) {
        if (next === files.length) {
          next += 1;
          zip.end();
        }
        return;
      }
      const file = files[next++];
      const bytes = await read(file.source);
      if (bytes) {
        // Photos and PDFs are already compressed; storing them is faster and as small.
        const entry = new ZipPassThrough(file.path);
        zip.add(entry);
        entry.push(bytes, true);
      } else {
        const entry = new ZipDeflate(`${file.path}.missing.txt`);
        zip.add(entry);
        entry.push(new TextEncoder().encode("This receipt could not be read from storage."), true);
      }
    },
    cancel() {
      zip?.terminate();
    },
  });
}
