import "server-only";
import ExcelJS from "exceljs";
import { MAX_UPLOAD, readTable, unpackedSize, type TableResult } from "@/lib/spreadsheet";
import {
  COLUMNS,
  FUNDING_CHOICES,
  KIND_CHOICES,
  IMPORT_LIMIT,
  RECEIPT_CHOICES,
  type Column,
  type ImportChoices,
} from "./import";

export const SHEET_NAME = "Expenses";
export { MAX_UPLOAD, unpackedSize };

const columnsFor = (choices: ImportChoices) =>
  (Object.keys(COLUMNS) as Column[]).filter(
    (c) => c !== "department" || choices.departments.length > 1,
  );

/** A blank sheet with dropdowns for the person's own categories and departments. */
export async function buildTemplate(choices: ImportChoices, currency: string) {
  const book = new ExcelJS.Workbook();
  book.creator = "space17 RMS";
  const sheet = book.addWorksheet(SHEET_NAME, { views: [{ state: "frozen", ySplit: 1 }] });
  const help = book.addWorksheet("How to fill");
  const lists = book.addWorksheet("Lists", { state: "veryHidden" });

  const categories = [...new Set(choices.categories.map((c) => c.name))].sort();
  categories.forEach((name, i) => (lists.getCell(i + 1, 1).value = name));
  choices.departments.forEach((d, i) => (lists.getCell(i + 1, 2).value = d.name));
  const listOf = (col: string, n: number) => [`Lists!$${col}$1:$${col}$${Math.max(n, 1)}`];
  const quoted = (values: readonly string[]) => [`"${values.join(",")}"`];

  const columns = columnsFor(choices);
  sheet.columns = columns.map((key) => ({
    key,
    header: key === "amount" ? `${COLUMNS.amount} (${currency})` : COLUMNS[key],
    width:
      { description: 36, seller: 26, phone: 22, category: 24, department: 22, reason: 36 }[
        key as string
      ] ?? 16,
  }));
  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F2937" } };
  header.height = 22;
  header.alignment = { vertical: "middle" };

  const dropdowns: Partial<Record<Column, string[]>> = {
    category: listOf("A", categories.length),
    department: listOf("B", choices.departments.length),
    funding: quoted(FUNDING_CHOICES),
    receipt: quoted(RECEIPT_CHOICES),
    kind: quoted(KIND_CHOICES),
  };
  columns.forEach((key, i) => {
    const column = sheet.getColumn(i + 1);
    if (key === "date") column.numFmt = "dd/mm/yyyy";
    if (key === "amount") column.numFmt = "#,##0.00";
    const formulae = dropdowns[key];
    for (let row = 2; row <= IMPORT_LIMIT + 1; row++) {
      const cell = sheet.getCell(row, i + 1);
      if (formulae)
        cell.dataValidation = {
          type: "list",
          allowBlank: true,
          formulae,
          showErrorMessage: true,
          errorTitle: COLUMNS[key],
          error: "Choose one from the list.",
        };
      if (key === "amount")
        cell.dataValidation = {
          type: "decimal",
          operator: "greaterThan",
          allowBlank: true,
          formulae: [0],
          showErrorMessage: true,
          errorTitle: "Amount",
          error: "Write the amount as a number, such as 1500.",
        };
    }
  });

  help.getColumn(1).width = 24;
  help.getColumn(2).width = 80;
  const notes: [string, string][] = [
    ["How to fill this sheet", ""],
    ["", `Use the ${SHEET_NAME} sheet. Write one expense on each row, starting on row 2.`],
    ["", "Don't change the headings. Up to 200 expenses in one upload."],
    ["", "Nothing goes to your head of department until you press Send after uploading."],
    ["", ""],
    [COLUMNS.date, "The day you paid, like 31/10/2026. It must be within the last year."],
    [COLUMNS.description, "Say what you bought, like Rice and beans for lunch."],
    [COLUMNS.seller, "The shop or person you paid."],
    [COLUMNS.phone, "Only if you know it. Leave it blank otherwise."],
    [COLUMNS.category, "Choose from the list."],
    ...(choices.departments.length > 1
      ? [[COLUMNS.department, "Choose which of your departments this was for."] as [string, string]]
      : []),
    [`${COLUMNS.amount} (${currency})`, "The total you paid, numbers only, like 1500."],
    [
      COLUMNS.funding,
      "Department funds, or Personal money if you used your own and should be paid back.",
    ],
    [COLUMNS.receipt, "Yes if you have a receipt. You'll add a photo of it after uploading."],
    [COLUMNS.kind, "Seller's receipt, or Our voucher if your head of department gave you one."],
    [COLUMNS.voucher, "For Our voucher only: the number printed on it."],
    [
      COLUMNS.reason,
      "Needed when you answer No, like The seller doesn't give receipts. From the set amount a receipt is always needed.",
    ],
  ];
  notes.forEach(([a, b], i) => {
    const row = help.getRow(i + 1);
    row.values = [a, b];
    row.getCell(1).font = { bold: true };
    row.getCell(2).alignment = { wrapText: true, vertical: "top" };
  });
  help.getCell(1, 1).font = { bold: true, size: 14 };

  return Buffer.from(await book.xlsx.writeBuffer());
}

export type SheetResult = TableResult<Column>;

/** Reads the filled rows of the expenses sheet, by heading so moved columns still work. */
export function readSheet(file: Uint8Array): Promise<SheetResult> {
  return readTable(file, {
    sheet: SHEET_NAME,
    columns: COLUMNS as Record<Column, string>,
    required: ["date", "description", "amount"],
    limit: IMPORT_LIMIT,
    noun: "expenses",
  });
}
