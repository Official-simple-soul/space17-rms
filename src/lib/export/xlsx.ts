import "server-only";
import ExcelJS from "exceljs";

export type ExportColumn<T> = {
  header: string;
  value: (row: T) => string | number | Date | null;
  width?: number;
  /** Amounts held in minor units, shown as money. */
  money?: boolean;
  date?: boolean;
};
export type ExportSheet<T> = { name: string; columns: ExportColumn<T>[]; rows: T[] };

/** Cells that start like a formula are written as text, so a spreadsheet never runs them. */
const safe = (value: string | number | Date | null) =>
  typeof value === "string" && /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;

const toDate = (value: string) => new Date(`${value.slice(0, 10)}T00:00:00Z`);

/** Lets sheets of different row types go in one workbook. */
export const sheet = <T>(s: ExportSheet<T>) => s as unknown as ExportSheet<unknown>;

export async function workbook(
  sheets: ExportSheet<unknown>[],
  info: { title: string; lines?: [string, string][] },
) {
  const book = new ExcelJS.Workbook();
  book.creator = "space17 RMS";
  book.created = new Date();
  for (const sheet of sheets) {
    const ws = book.addWorksheet(sheet.name.slice(0, 31), {
      views: [{ state: "frozen", ySplit: 1 }],
    });
    ws.columns = sheet.columns.map((c, i) => ({
      key: String(i),
      header: c.header,
      width: c.width ?? (c.money ? 16 : c.date ? 13 : 24),
      style: c.money ? { numFmt: "#,##0.00" } : c.date ? { numFmt: "dd/mm/yyyy" } : {},
    }));
    const header = ws.getRow(1);
    header.font = { bold: true, color: { argb: "FFFFFFFF" } };
    header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F2937" } };
    for (const row of sheet.rows)
      ws.addRow(
        sheet.columns.map((c) => {
          const v = c.value(row);
          if (v === null || v === "") return null;
          if (c.money && typeof v === "number") return v / 100;
          if (c.date && typeof v === "string") return toDate(v);
          return safe(v);
        }),
      );
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sheet.columns.length } };
  }
  const about = book.addWorksheet("About");
  about.getColumn(1).width = 22;
  about.getColumn(2).width = 60;
  about.addRow([info.title]).font = { bold: true, size: 14 };
  for (const [k, v] of info.lines ?? []) about.addRow([k, safe(v)]);
  return Buffer.from(await book.xlsx.writeBuffer());
}

export const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export function download(file: Buffer | Uint8Array, name: string, type: string) {
  return new Response(new Uint8Array(file), {
    headers: {
      "Content-Type": type,
      "Content-Disposition": `attachment; filename="${name.replace(/[^\w.-]+/g, "-")}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
