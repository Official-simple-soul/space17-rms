import "server-only";
import ExcelJS from "exceljs";

/** A cell as read from a sheet. */
export type Cell = string | number | boolean | Date | null;
export type TableRow<K extends string> = { row: number; cells: Partial<Record<K, Cell>> };

/** Uploads bigger than this aren't read. A full template is far smaller. */
export const MAX_UPLOAD = 900 * 1024;
const MAX_UNPACKED = 40 * 1024 * 1024;

/** An xlsx file is a zip. Refuse files that would unpack to something huge before reading them. */
export function unpackedSize(file: Uint8Array): number | null {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  let end = -1;
  for (let i = file.length - 22; i >= Math.max(0, file.length - 65_557); i--)
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  if (end < 0) return null;
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > file.length || view.getUint32(at, true) !== 0x02014b50) return null;
    const size = view.getUint32(at + 24, true);
    if (size === 0xffffffff) return null;
    total += size;
    at +=
      46 +
      view.getUint16(at + 28, true) +
      view.getUint16(at + 30, true) +
      view.getUint16(at + 32, true);
  }
  return total;
}

/** A heading without its note in brackets, so "Amount (NGN)" matches "Amount". */
export const plainHeading = (s: string) =>
  s
    .replace(/\(.*\)/, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

export function toCell(value: ExcelJS.CellValue): Cell {
  if (value == null) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return value;
  if (value instanceof Date) return value;
  if (typeof value === "object") {
    if ("richText" in value) return value.richText.map((t) => t.text).join("");
    if ("result" in value) return toCell((value.result ?? null) as ExcelJS.CellValue);
    if ("text" in value) return String(value.text);
  }
  return null;
}

export type TableResult<K extends string> =
  { ok: true; rows: TableRow<K>[] } | { ok: false; message: string };

/** Reads the filled rows of a template's main sheet, by heading so moved columns still work. */
export async function readTable<K extends string>(
  file: Uint8Array,
  options: {
    sheet: string;
    columns: Record<K, string>;
    /** Older headings still accepted for a column, such as one since renamed. */
    aliases?: Partial<Record<K, string[]>>;
    required: K[];
    limit: number;
    /** What one row is, in the plural, such as "expenses". */
    noun: string;
  },
): Promise<TableResult<K>> {
  const size = unpackedSize(file);
  if (size === null) return { ok: false, message: "This isn't an Excel file. Use the template." };
  if (size > MAX_UNPACKED) return { ok: false, message: "This file is too big to read." };
  const book = new ExcelJS.Workbook();
  try {
    await book.xlsx.load(
      file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as never,
    );
  } catch {
    return { ok: false, message: "This file couldn't be opened. Save it as .xlsx and try again." };
  }
  const sheet = book.getWorksheet(options.sheet) ?? book.worksheets[0];
  if (!sheet) return { ok: false, message: "This file has no sheets." };

  const keys = Object.keys(options.columns) as K[];
  const positions = new Map<K, number>();
  sheet.getRow(1).eachCell((cell, col) => {
    const heading = plainHeading(String(toCell(cell.value) ?? ""));
    const key = keys.find((k) =>
      [options.columns[k], ...(options.aliases?.[k] ?? [])].some(
        (h) => plainHeading(h) === heading,
      ),
    );
    if (key && !positions.has(key)) positions.set(key, col);
  });
  const missing = options.required.filter((k) => !positions.has(k));
  if (missing.length)
    return {
      ok: false,
      message: `The headings don't match the template. Missing: ${missing.map((k) => options.columns[k]).join(", ")}.`,
    };

  const rows: TableRow<K>[] = [];
  for (let r = 2; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const cells: TableRow<K>["cells"] = {};
    for (const [key, col] of positions) cells[key] = toCell(row.getCell(col).value);
    if (Object.values(cells).some((c) => c !== null && String(c).trim() !== "")) {
      if (rows.length === options.limit)
        return {
          ok: false,
          message: `This sheet has more than ${options.limit} ${options.noun}. Split it into smaller files.`,
        };
      rows.push({ row: r, cells });
    }
  }
  if (!rows.length)
    return {
      ok: false,
      message: `The sheet has no ${options.noun} yet. Fill in a row and upload it again.`,
    };
  return { ok: true, rows };
}

/** Dark, bold headings like the other templates. */
export function styleHeader(sheet: ExcelJS.Worksheet) {
  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F2937" } };
  header.height = 22;
  header.alignment = { vertical: "middle" };
}

/** The "How to fill" sheet: a title, then a heading and its explanation on each row. */
export function writeHelp(sheet: ExcelJS.Worksheet, notes: [string, string][]) {
  sheet.getColumn(1).width = 24;
  sheet.getColumn(2).width = 80;
  notes.forEach(([a, b], i) => {
    const row = sheet.getRow(i + 1);
    row.values = [a, b];
    row.getCell(1).font = { bold: true };
    row.getCell(2).alignment = { wrapText: true, vertical: "top" };
  });
  sheet.getCell(1, 1).font = { bold: true, size: 14 };
}
