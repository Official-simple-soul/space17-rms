import "server-only";
import type ExcelJS from "exceljs";

/** The look shared by the budget and the monthly report a funder receives. */

/** Cells that start like a formula are written as text, so a spreadsheet never runs them. */
export const safe = (value: string | null) =>
  value && /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
export const MONEY = "#,##0.00";
export const INK = "FF1F2937";
export const MUTED = "FF6B7280";
export const LINK = "FF1D4ED8";
const BAND = "FFF3F5F8";
const RULE = "FFD5DAE1";
const thin = { style: "thin" as const, color: { argb: RULE } };
export const HEAD: Partial<ExcelJS.Style> = {
  font: { bold: true, color: { argb: "FFFFFFFF" } },
  fill: { type: "pattern", pattern: "solid", fgColor: { argb: INK } },
  alignment: { vertical: "middle", wrapText: true },
  border: { top: thin, bottom: thin, left: thin, right: thin },
};

/**
 * A tab name Excel accepts: no []:*?/\, at most 31 characters, and unique in the file. A long
 * name loses a trailing "Unit" first, then is cut at a word.
 */
export function tabName(name: string, taken: Set<string>) {
  let base =
    name
      .replace(/[[\]:*?/\\]/g, " ")
      .replace(/\s+/g, " ")
      .trim() || "Unit";
  if (base.length > 31) base = base.replace(/ Unit$/i, "");
  if (base.length > 31)
    base = base
      .slice(0, 31)
      .replace(/[ ,&-]+\S*$/, "")
      .replace(/( and| &|,)$/i, "");
  let tab = base.slice(0, 31);
  for (let n = 2; taken.has(tab.toLowerCase()); n++)
    tab = `${base.slice(0, 31 - ` (${n})`.length)} (${n})`;
  taken.add(tab.toLowerCase());
  return tab;
}

/** The organisation, the title and a line under it, as the top of every tab. */
export function letterhead(
  sheet: ExcelJS.Worksheet,
  width: number,
  lines: [string, string, string],
) {
  const [org, title, sub] = lines;
  sheet.addRow([safe(org)]).font = { bold: true, size: 16, color: { argb: INK } };
  sheet.addRow([title]).font = { bold: true, size: 13, color: { argb: INK } };
  sheet.addRow([sub]).font = { size: 10, color: { argb: MUTED } };
  for (const r of [1, 2, 3]) sheet.mergeCells(r, 1, r, width);
  sheet.getRow(1).height = 24;
  sheet.addRow([]);
}

/** A table heading row. */
export function heading(sheet: ExcelJS.Worksheet, labels: string[]) {
  const row = sheet.addRow(labels);
  row.height = 32;
  // Each cell gets its own copy: exceljs changes a style in place, and HEAD is shared.
  row.eachCell((c) => (c.style = structuredClone(HEAD)));
  return row;
}

export function printSetup(
  sheet: ExcelJS.Worksheet,
  orientation: "portrait" | "landscape",
  head: number,
) {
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

/** Light rules between rows, and every other row shaded. */
export function band(row: ExcelJS.Row, odd: boolean, width: number) {
  for (let c = 1; c <= width; c++) {
    const cell = row.getCell(c);
    cell.border = { bottom: thin };
    if (odd) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BAND } };
  }
}

export function totalRow(row: ExcelJS.Row, width: number) {
  row.font = { bold: true };
  for (let c = 1; c <= width; c++)
    row.getCell(c).border = {
      top: { style: "thin", color: { argb: INK } },
      bottom: { style: "double", color: { argb: INK } },
    };
}

/** A quiet line across the table, such as a unit with nothing this month. */
export function emptyRow(sheet: ExcelJS.Worksheet, width: number, text: string) {
  const row = sheet.addRow(["", text]);
  row.font = { italic: true, color: { argb: MUTED } };
  sheet.mergeCells(row.number, 2, row.number, width);
  band(row, false, width);
  return row;
}

/** Small italic notes under a table, each across the sheet. */
export function notes(sheet: ExcelJS.Worksheet, width: number, lines: string[]) {
  sheet.addRow([]);
  for (const n of lines) {
    const row = sheet.addRow(["", safe(n)]);
    row.font = { italic: true, size: 9, color: { argb: MUTED } };
    sheet.mergeCells(row.number, 2, row.number, width);
  }
}

/**
 * Lines for HR to sign as preparer and `approver` as approver. The left block uses column B, the
 * right one columns `right` to `width`.
 */
export function signOff(
  sheet: ExcelJS.Worksheet,
  width: number,
  right: number,
  preparedBy: string,
  approver: string,
) {
  sheet.addRow([]);
  sheet.addRow([]);
  const title = sheet.addRow([]);
  title.getCell(2).value = "Prepared by (HR)";
  title.getCell(right).value = `Approved by (${approver})`;
  title.font = { bold: true, size: 10 };
  sheet.mergeCells(title.number, right, title.number, width);
  for (const label of ["Name", "Signature", "Date"]) {
    sheet.addRow([]);
    const row = sheet.addRow([]);
    if (label === "Name") row.getCell(2).value = safe(preparedBy);
    row.height = 22;
    for (const c of [2, ...Array.from({ length: width - right + 1 }, (_, i) => right + i)])
      row.getCell(c).border = { bottom: { style: "thin", color: { argb: MUTED } } };
    sheet.mergeCells(row.number, right, row.number, width);
    const caption = sheet.addRow([]);
    caption.getCell(2).value = label;
    caption.getCell(right).value = label;
    caption.font = { size: 8, color: { argb: MUTED } };
    sheet.mergeCells(caption.number, right, caption.number, width);
  }
}
