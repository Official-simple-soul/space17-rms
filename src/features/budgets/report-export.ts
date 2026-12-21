import "server-only";
import ExcelJS from "exceljs";
import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { formatDate, formatMonth } from "@/lib/format";
import { receiptPaths, reportStatusOf, settled, spentOf, type MonthReport } from "./month-report";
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
const PAID_FROM = { department: "Unit funds", personal: "Staff's own money" } as const;
const APPROVER = "Director of Child Development";

/** What the funder should know about a unit's figures, in a few words. */
function remarksOf(u: MonthReport["units"][number]) {
  const remarks: string[] = [];
  if (!settled(u)) remarks.push(`Unit report ${reportStatusOf(u).toLowerCase()}`);
  if (u.corrections_minor) remarks.push("Includes approved corrections");
  if (u.released_minor > u.confirmed_minor)
    remarks.push("Some funds not yet confirmed as received");
  return remarks.length ? remarks.join("; ") : null;
}

/**
 * The workbook in the monthly financial report, laid out like the reporting template: a summary of
 * what each unit received and spent, with a place to sign, then each unit's payments on its own
 * tab. Every active unit is there, even one with nothing this month. There is nothing about the
 * budget: the budget stays inside the organisation.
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
  book.creator = info.organisation;
  book.created = new Date();
  book.title = `${info.organisation} monthly financial report for ${month}`;

  const names = [
    ...new Set([
      ...report.units.map((u) => u.department),
      ...report.expenses.map((e) => e.department),
    ]),
  ];
  const taken = new Set(["summary"]);
  const tabs = new Map(names.map((n) => [n, tabName(n, taken)]));

  // Summary ----------------------------------------------------------------------------------
  const W = 9;
  const summary = book.addWorksheet("Summary", {
    views: [{ showGridLines: false }],
    properties: { tabColor: { argb: INK } },
  });
  summary.columns = [
    { width: 6 },
    { width: 30 },
    { width: 17 },
    { width: 17 },
    { width: 18 },
    { width: 17 },
    { width: 12 },
    { width: 12 },
    { width: 40 },
  ];
  const withReceipt = report.expenses.filter((e) => e.evidence !== "missing").length;
  letterhead(summary, W, [
    info.organisation,
    `Monthly financial report · ${month}`,
    safe(
      `${prepared} · ${report.expenses.length ? Math.floor((withReceipt / report.expenses.length) * 100) : 100}% of payments have a receipt or voucher`,
    ) ?? "",
  ]);
  const head = heading(summary, [
    "S/N",
    "Unit",
    `Funds received (${cur})`,
    `Paid from unit funds (${cur})`,
    `Paid with staff's own money (${cur})`,
    `Total spent (${cur})`,
    "Number of payments",
    "Without a receipt",
    "Remarks",
  ]);
  const first = head.number + 1;
  report.units.forEach((u, i) => {
    const row = summary.addRow([
      i + 1,
      null,
      naira(u.released_minor),
      naira(spentOf(u)),
      naira(u.personal_minor),
      null,
      u.expenses,
      u.missing_receipts,
      safe(remarksOf(u)),
    ]);
    row.alignment = { vertical: "top" };
    row.getCell(2).value = { text: u.department, hyperlink: `#'${tabs.get(u.department)}'!A1` };
    row.getCell(2).font = { color: { argb: LINK }, underline: true };
    row.getCell(6).value = {
      formula: `D${row.number}+E${row.number}`,
      result: (spentOf(u) + u.personal_minor) / 100,
    };
    row.getCell(1).alignment = { horizontal: "center", vertical: "top" };
    for (const c of [7, 8]) row.getCell(c).alignment = { horizontal: "center", vertical: "top" };
    row.getCell(9).alignment = { wrapText: true, vertical: "top" };
    band(row, i % 2 === 1, W);
    if (u.missing_receipts) row.getCell(8).font = { bold: true, color: { argb: RED } };
  });
  const last = first + report.units.length - 1;
  const sums: [string, (u: MonthReport["units"][number]) => number][] = [
    ["C", (u) => u.released_minor / 100],
    ["D", (u) => spentOf(u) / 100],
    ["E", (u) => u.personal_minor / 100],
    ["F", (u) => (spentOf(u) + u.personal_minor) / 100],
    ["G", (u) => u.expenses],
    ["H", (u) => u.missing_receipts],
  ];
  const total = summary.addRow(["", "Total"]);
  for (const [col, pick] of sums) {
    const result = report.units.reduce((n, u) => n + pick(u), 0);
    total.getCell(col).value = report.units.length
      ? { formula: `SUM(${col}${first}:${col}${last})`, result }
      : result;
  }
  for (const c of [7, 8]) total.getCell(c).alignment = { horizontal: "center" };
  totalRow(total, W);
  for (let c = 3; c <= 6; c++) summary.getColumn(c).numFmt = MONEY;
  notes(summary, W, [
    "Paid from unit funds is what each unit paid from the money it received, with any approved corrections. Money staff paid from their own pocket is repaid to them separately.",
    "Each unit's payments are on its own tab; click a unit's name to open it. Receipts and vouchers are in the Receipts folder, one folder per unit, each named with the S/N of its row.",
  ]);
  signOff(summary, W, 6, info.preparedBy, APPROVER);
  printSetup(summary, "landscape", head.number);

  // One tab per unit -------------------------------------------------------------------------
  const EW = 9;
  for (const name of names) {
    const lines = report.expenses.filter((e) => e.department === name);
    const sheet = book.addWorksheet(tabs.get(name)!, {
      views: [{ showGridLines: false, state: "frozen", ySplit: 6 }],
    });
    sheet.columns = [
      { width: 6 },
      { width: 12 },
      { width: 34 },
      { width: 24 },
      { width: 8 },
      { width: 15 },
      { width: 17 },
      { width: 18 },
      { width: 34 },
    ];
    letterhead(sheet, EW, [
      info.organisation,
      `${name} · Monthly financial report · ${month}`,
      safe(prepared) ?? "",
    ]);
    const header = heading(sheet, [
      "S/N",
      "Date",
      "What it was for",
      "Paid to",
      "Qty",
      `Amount (${cur})`,
      "Paid from",
      "Evidence",
      "Why no receipt / notes",
    ]);
    // "Voucher / Receipt" sits under Evidence; every other heading spans both rows.
    const under = heading(sheet, ["", "", "", "", "", "", "", "Voucher / Receipt", ""]);
    under.height = 18;
    for (let c = 1; c <= EW; c++) {
      under.getCell(c).style = structuredClone(header.getCell(c).style);
      if (c !== 8) sheet.mergeCells(header.number, c, under.number, c);
    }
    for (const cell of [header.getCell(8), under.getCell(8)])
      cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    const start = under.number + 1;
    lines.forEach((e, i) => {
      const files = links.get(e.id) ?? [];
      const label =
        e.evidence === "missing"
          ? "No receipt"
          : e.receipt_kind === "voucher"
            ? "Voucher"
            : "Receipt";
      const note = [
        e.receipt_kind === "voucher" && e.voucher_number ? `Voucher No. ${e.voucher_number}` : null,
        e.no_receipt_reason,
      ]
        .filter(Boolean)
        .join(". ");
      const row = sheet.addRow([
        i + 1,
        new Date(`${e.date}T00:00:00Z`),
        safe(e.description),
        safe(e.seller),
        e.quantity,
        naira(e.total_minor),
        PAID_FROM[e.funding],
        label,
        safe(note || null),
      ]);
      row.alignment = { vertical: "top", wrapText: true };
      row.getCell(1).alignment = { horizontal: "center", vertical: "top" };
      row.getCell(5).alignment = { horizontal: "center", vertical: "top" };
      row.getCell(8).alignment = { horizontal: "center", vertical: "top" };
      row.getCell(2).numFmt = "dd/mm/yyyy";
      band(row, i % 2 === 1, EW);
      if (files.length) {
        row.getCell(8).value = { text: label, hyperlink: files[0].path };
        row.getCell(8).font = { color: { argb: LINK }, underline: true };
      } else if (e.evidence === "missing")
        row.getCell(8).font = { bold: true, color: { argb: RED } };
    });
    if (!lines.length) emptyRow(sheet, EW, "No payments this month.");
    const end = sheet.addRow([
      "",
      "",
      "Total",
      "",
      "",
      lines.length
        ? {
            formula: `SUM(F${start}:F${start + lines.length - 1})`,
            result: lines.reduce((n, e) => n + e.total_minor, 0) / 100,
          }
        : 0,
    ]);
    totalRow(end, EW);
    sheet.getColumn(6).numFmt = MONEY;
    printSetup(sheet, "landscape", header.number);
  }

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
