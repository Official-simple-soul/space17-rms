import "server-only";
import ExcelJS from "exceljs";
import { readTable, styleHeader, writeHelp, type TableResult } from "@/lib/spreadsheet";
import { COLUMNS, IMPORT_LIMIT, PROVISION_CHOICES, type Column } from "./import";
import type { RequestOptions } from "./schema";

export const SHEET_NAME = "Requests";

const columnsFor = (options: RequestOptions) =>
  (Object.keys(COLUMNS) as Column[]).filter(
    (c) => c !== "department" || options.departments.length > 1,
  );

/** A blank sheet with the person's own departments and the categories as dropdowns. */
export async function buildTemplate(options: RequestOptions, currency: string) {
  const book = new ExcelJS.Workbook();
  book.creator = "space17 RMS";
  const sheet = book.addWorksheet(SHEET_NAME, { views: [{ state: "frozen", ySplit: 1 }] });
  const help = book.addWorksheet("How to fill");
  const lists = book.addWorksheet("Lists", { state: "veryHidden" });

  options.categories.forEach((c, i) => (lists.getCell(i + 1, 1).value = c.name));
  options.departments.forEach((d, i) => (lists.getCell(i + 1, 2).value = d.name));
  const listOf = (col: string, n: number) => [`Lists!$${col}$1:$${col}$${Math.max(n, 1)}`];

  const columns = columnsFor(options);
  sheet.columns = columns.map((key) => ({
    key,
    header: key === "price" ? `${COLUMNS.price} (${currency})` : COLUMNS[key],
    width:
      { title: 32, purpose: 40, department: 22, category: 24, provision: 20, supplier: 26 }[
        key as string
      ] ?? 16,
  }));
  styleHeader(sheet);

  const dropdowns: Partial<Record<Column, string[]>> = {
    category: listOf("A", options.categories.length),
    department: listOf("B", options.departments.length),
    provision: [`"${PROVISION_CHOICES.join(",")}"`],
  };
  columns.forEach((key, i) => {
    const column = sheet.getColumn(i + 1);
    if (key === "neededBy") column.numFmt = "dd/mm/yyyy";
    if (key === "price") column.numFmt = "#,##0.00";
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
      if (key === "price" || key === "quantity")
        cell.dataValidation = {
          type: "decimal",
          operator: key === "price" ? "greaterThanOrEqual" : "greaterThan",
          allowBlank: true,
          formulae: [0],
          showErrorMessage: true,
          errorTitle: COLUMNS[key],
          error: "Write a number, such as 1500.",
        };
    }
  });

  writeHelp(help, [
    ["How to fill this sheet", ""],
    ["", `Use the ${SHEET_NAME} sheet. Write one request on each row, starting on row 2.`],
    ["", `Don't change the headings. Up to ${IMPORT_LIMIT} requests in one upload.`],
    ["", "After you upload, every row is checked. Nothing is sent until you press Send."],
    ["", ""],
    [COLUMNS.title, "Like Printer toner, or Venue for the end-of-year party."],
    [COLUMNS.purpose, "A short reason the approver will read."],
    ...(options.departments.length > 1
      ? [[COLUMNS.department, "Choose which of your departments it's for."] as [string, string]]
      : []),
    [COLUMNS.category, "Choose from the list, or leave it empty."],
    [COLUMNS.provision, "Give me the money, or Provide it for me. Empty means Give me the money."],
    [COLUMNS.quantity, "How many. Empty means 1."],
    [
      `${COLUMNS.price} (${currency})`,
      "The price of one, numbers only, like 1500. Needed when you ask for the money; optional when it's provided.",
    ],
    [COLUMNS.neededBy, "The date you need it, like 31/12/2026. Leave it empty if there's no rush."],
    [COLUMNS.supplier, "Where to buy it, if you know."],
  ]);

  return Buffer.from(await book.xlsx.writeBuffer());
}

/** Reads the filled rows of the requests sheet. */
export function readSheet(file: Uint8Array): Promise<TableResult<Column>> {
  return readTable(file, {
    sheet: SHEET_NAME,
    columns: COLUMNS as Record<Column, string>,
    required: ["title", "purpose", "price"],
    limit: IMPORT_LIMIT,
    noun: "requests",
  });
}
