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

const RED = "FFC4202A";
const naira = (minor: number | null) => (minor === null ? null : minor / 100);

/**
 * The workbook in the monthly report. A summary of every unit's money and spending against its
 * budget, with a place to sign; then each unit's expenses on its own tab, the changes to the budget
 * and notes. Every active unit is there, even one with nothing this month.
 */
export async function monthWorkbook(
  report: MonthReport,
  links: ReturnType<typeof receiptPaths>,
  info: { organisation: string; preparedBy: string; preparedOn: string },
) {
  const cur = report.currency;
  const month = formatMonth(report.month);
  const prepared = `Prepared by ${info.preparedBy} on ${formatDate(info.preparedOn)}`;
  const book = new ExcelJS.Workbook();
  book.creator = "space17 RMS";
  book.created = new Date();
  book.title = `${info.organisation} monthly report for ${month}`;

  const names = [
    ...new Set([
      ...report.units.map((u) => u.department),
      ...report.expenses.map((e) => e.department),
    ]),
  ];
  const taken = new Set(["summary", "changes to budget", "notes"]);
  const tabs = new Map(names.map((n) => [n, tabName(n, taken)]));

  // Summary ----------------------------------------------------------------------------------
  const W = 11;
  const summary = book.addWorksheet("Summary", {
    views: [{ showGridLines: false }],
    properties: { tabColor: { argb: INK } },
  });
  summary.columns = [
    { width: 6 },
    { width: 30 },
    { width: 16 },
    { width: 16 },
    { width: 16 },
    { width: 16 },
    { width: 16 },
    { width: 15 },
    { width: 17 },
    { width: 12 },
    { width: 40 },
  ];
  const withReceipt = report.expenses.filter((e) => e.evidence !== "missing").length;
  letterhead(summary, W, [
    info.organisation,
    `Monthly expense report · ${month}`,
    safe(
      `${prepared} · ${report.expenses.length ? Math.floor((withReceipt / report.expenses.length) * 100) : 100}% of expenses have a receipt or voucher`,
    ) ?? "",
  ]);
  const head = heading(summary, [
    "S/N",
    "Unit",
    "Report",
    `Brought forward (${cur})`,
    `Budget (${cur})`,
    `Received (${cur})`,
    `Spent (${cur})`,
    `Given back (${cur})`,
    `Carried forward (${cur})`,
    "Spent vs budget",
    `Reason for the difference (over ${report.variance_pct}%)`,
  ]);
  const first = head.number + 1;
  report.units.forEach((u, i) => {
    const v = u.variances[0];
    const row = summary.addRow([
      i + 1,
      null,
      reportStatusOf(u),
      naira(u.brought_forward_minor),
      naira(u.budget_minor),
      naira(u.released_minor),
      naira(spentOf(u)),
      naira(u.given_back_minor),
      naira(u.carried_forward_minor),
      !u.in_budget
        ? "Not in budget"
        : !v
          ? null
          : v.budgeted_minor
            ? (v.spent_minor - v.budgeted_minor) / v.budgeted_minor
            : "Not budgeted",
      safe(v?.note ?? (v?.flagged ? "No reason given yet" : null)),
    ]);
    row.getCell(2).value = { text: u.department, hyperlink: `#'${tabs.get(u.department)}'!A1` };
    row.getCell(2).font = { color: { argb: LINK }, underline: true };
    row.getCell(1).alignment = { horizontal: "center", vertical: "top" };
    row.getCell(10).numFmt = "+0%;-0%;0%";
    row.getCell(10).alignment = { horizontal: "center", vertical: "top" };
    row.getCell(11).alignment = { wrapText: true, vertical: "top" };
    band(row, i % 2 === 1, W);
    if (v?.flagged) row.getCell(10).font = { bold: true, color: { argb: RED } };
    if (v?.flagged && !v.note) row.getCell(11).font = { italic: true, color: { argb: RED } };
  });
  const last = first + report.units.length - 1;
  const sums: [string, (u: MonthReport["units"][number]) => number][] = [
    ["D", (u) => u.brought_forward_minor],
    ["E", (u) => u.budget_minor],
    ["F", (u) => u.released_minor],
    ["G", spentOf],
    ["H", (u) => u.given_back_minor],
    ["I", (u) => u.carried_forward_minor],
  ];
  const total = summary.addRow(["", "Total"]);
  for (const [col, pick] of sums) {
    const result = report.units.reduce((n, u) => n + pick(u), 0) / 100;
    total.getCell(col).value = report.units.length
      ? { formula: `SUM(${col}${first}:${col}${last})`, result }
      : result;
  }
  totalRow(total, W);
  for (let c = 4; c <= 9; c++) summary.getColumn(c).numFmt = MONEY;
  notes(summary, W, [
    "Carried forward = brought forward + received − spent − given back. It becomes next month's brought forward.",
    "Spent is what each unit spent from its funds, with approved corrections. Money staff spent from their own pocket is listed on the unit's tab and repaid separately.",
    `Spending more than ${report.variance_pct}% away from the budget is shown in red and needs a reason.`,
    "Each unit's expenses are on its own tab; click a unit's name to open it. Receipts are in the Receipts folder, one folder per unit.",
  ]);
  signOff(summary, W, 6, info.preparedBy);
  printSetup(summary, "landscape", head.number);

  // One tab per unit -------------------------------------------------------------------------
  const EW = 11;
  for (const name of names) {
    const lines = report.expenses.filter((e) => e.department === name);
    const sheet = book.addWorksheet(tabs.get(name)!, {
      views: [{ showGridLines: false, state: "frozen", ySplit: 5 }],
    });
    sheet.columns = [
      { width: 6 },
      { width: 12 },
      { width: 34 },
      { width: 24 },
      { width: 15 },
      { width: 17 },
      { width: 22 },
      { width: 7 },
      { width: 30 },
      { width: 16 },
      { width: 20 },
    ];
    letterhead(sheet, EW, [
      info.organisation,
      `${name} · Expenses for ${month}`,
      safe(prepared) ?? "",
    ]);
    const header = heading(sheet, [
      "S/N",
      "Date",
      "What it was for",
      "Seller",
      `Amount (${cur})`,
      "Paid with",
      "Receipt",
      "Files",
      "Why no receipt",
      "Request",
      "Entered by",
    ]);
    const start = header.number + 1;
    lines.forEach((e, i) => {
      const files = links.get(e.id) ?? [];
      const label =
        e.receipt_kind === "voucher" && e.voucher_number
          ? `Voucher No. ${e.voucher_number}`
          : e.evidence === "missing"
            ? "No receipt"
            : "Receipt";
      const row = sheet.addRow([
        i + 1,
        new Date(`${e.date}T00:00:00Z`),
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
      row.alignment = { vertical: "top", wrapText: true };
      row.getCell(1).alignment = { horizontal: "center", vertical: "top" };
      row.getCell(2).numFmt = "dd/mm/yyyy";
      band(row, i % 2 === 1, EW);
      if (files.length) {
        row.getCell(7).value = { text: `${label} (open)`, hyperlink: files[0].path };
        row.getCell(7).font = { color: { argb: LINK }, underline: true };
      }
    });
    if (!lines.length) emptyRow(sheet, EW, "No expenses this month.");
    const end = sheet.addRow([
      "",
      "",
      "Total",
      "",
      lines.length
        ? {
            formula: `SUM(E${start}:E${start + lines.length - 1})`,
            result: lines.reduce((n, e) => n + e.total_minor, 0) / 100,
          }
        : 0,
    ]);
    totalRow(end, EW);
    sheet.getColumn(5).numFmt = MONEY;
    printSetup(sheet, "landscape", header.number);
  }

  // Changes to the budget ---------------------------------------------------------------------
  const CW = 8;
  const changes = book.addWorksheet("Changes to budget", {
    views: [{ showGridLines: false, state: "frozen", ySplit: 5 }],
  });
  changes.columns = [
    { width: 24 },
    { width: 16 },
    { width: 32 },
    { width: 24 },
    { width: 16 },
    { width: 16 },
    { width: 16 },
    { width: 44 },
  ];
  letterhead(changes, CW, [
    info.organisation,
    `Changes to the budget · ${month}`,
    "Items reduced, replaced, removed, added or refunded after the budget was agreed",
  ]);
  const ch = heading(changes, [
    "Unit",
    "Ref",
    "Item",
    "What changed",
    `Asked (${cur})`,
    `Approved (${cur})`,
    `Given back (${cur})`,
    "Reason",
  ]);
  report.changes.forEach((c, i) => {
    const row = changes.addRow([
      safe(c.department),
      safe(c.number),
      safe(c.title),
      changeOf(c),
      naira(c.asked_minor),
      naira(c.approved_minor),
      naira(c.refund_minor),
      safe(c.reason),
    ]);
    row.alignment = { vertical: "top", wrapText: true };
    band(row, i % 2 === 1, CW);
  });
  if (!report.changes.length) emptyRow(changes, CW, "No changes to the budget this month.");
  for (const c of [5, 6, 7]) changes.getColumn(c).numFmt = MONEY;
  printSetup(changes, "landscape", ch.number);

  // Notes ------------------------------------------------------------------------------------
  const sheet = book.addWorksheet("Notes", { views: [{ showGridLines: false }] });
  sheet.getColumn(1).width = 110;
  sheet.addRow(["Notes"]).font = { bold: true, size: 13 };
  const list = notesOf(report);
  for (const n of list.length ? list : ["Nothing to note."]) sheet.addRow([safe(n)]);
  sheet.addRow([]);
  sheet.addRow([
    "Receipts are in the Receipts folder next to this file, by unit. Keep them together so the links on each unit's tab open.",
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
