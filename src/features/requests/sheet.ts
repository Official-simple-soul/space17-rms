import "server-only";
import ExcelJS from "exceljs";
import { readTable, styleHeader, writeHelp, type TableResult } from "@/lib/spreadsheet";
import {
  BUDGET_COLUMNS,
  BUDGET_TOTAL,
  COLUMNS,
  IMPORT_LIMIT,
  PRIORITY_CHOICES,
  PROVISION_CHOICES,
  type BudgetColumn,
  type Column,
} from "./import";
import type { RequestOptions } from "./schema";

export const SHEET_NAME = "Requests";

const columnsFor = (options: RequestOptions) =>
  (Object.keys(COLUMNS) as Column[]).filter(
    (c) => c !== "department" || options.departments.length > 1,
  );

/** A blank sheet with the person's own departments as a dropdown. */
export async function buildTemplate(options: RequestOptions, currency: string) {
  const book = new ExcelJS.Workbook();
  book.creator = "space17 RMS";
  const sheet = book.addWorksheet(SHEET_NAME, { views: [{ state: "frozen", ySplit: 1 }] });
  const help = book.addWorksheet("How to fill");
  const lists = book.addWorksheet("Lists", { state: "veryHidden" });

  options.departments.forEach((d, i) => (lists.getCell(i + 1, 2).value = d.name));
  const listOf = (col: string, n: number) => [`Lists!$${col}$1:$${col}$${Math.max(n, 1)}`];

  const columns = columnsFor(options);
  sheet.columns = columns.map((key) => ({
    key,
    header: key === "price" ? `${COLUMNS.price} (${currency})` : COLUMNS[key],
    width:
      {
        title: 32,
        purpose: 40,
        department: 22,
        provision: 20,
        supplier: 26,
        priority: 18,
        priorityReason: 36,
      }[key as string] ?? 16,
  }));
  styleHeader(sheet);

  const dropdowns: Partial<Record<Column, string[]>> = {
    department: listOf("B", options.departments.length),
    provision: [`"${PROVISION_CHOICES.join(",")}"`],
    priority: [`"${PRIORITY_CHOICES.join(",")}"`],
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
    [
      "",
      'Buying several things for one job? Put them all in this sheet. After you upload, choose "Yes, send as one request".',
    ],
    ["", ""],
    [COLUMNS.title, "Like Printer toner, or Venue for the end-of-year party."],
    [COLUMNS.purpose, "A short reason the approver will read."],
    ...(options.departments.length > 1
      ? [[COLUMNS.department, "Choose which of your departments it's for."] as [string, string]]
      : []),
    [COLUMNS.provision, "Give me the money, or Provide it for me. Empty means Give me the money."],
    [COLUMNS.quantity, "How many. Empty means 1."],
    [
      `${COLUMNS.price} (${currency})`,
      "The price of one, numbers only, like 1500. Needed when you ask for the money; optional when it's provided.",
    ],
    [COLUMNS.neededBy, "The date you need it, like 31/12/2026. Leave it empty if there's no rush."],
    [COLUMNS.supplier, "Where to buy it, if you know."],
    [COLUMNS.priority, "Urgent if something stops or someone is at risk. Empty means Normal."],
    [COLUMNS.priorityReason, "Needed only when you choose Urgent."],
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

export const BUDGET_SHEET = "Budget";

/**
 * The monthly budget template: Item, Quantity, Unit cost, Total cost and Remark. The total is a
 * formula in a locked column, so it always equals quantity × unit cost and can't be typed over.
 */
export async function buildBudgetTemplate(unit: string, currency: string) {
  const book = new ExcelJS.Workbook();
  book.creator = "space17 RMS";
  const sheet = book.addWorksheet(BUDGET_SHEET, { views: [{ state: "frozen", ySplit: 1 }] });
  const help = book.addWorksheet("How to fill");
  sheet.columns = [
    { header: BUDGET_COLUMNS.title, width: 40 },
    { header: BUDGET_COLUMNS.quantity, width: 12 },
    { header: `${BUDGET_COLUMNS.price} (${currency})`, width: 18, style: { numFmt: "#,##0.00" } },
    { header: `${BUDGET_TOTAL} (${currency})`, width: 20, style: { numFmt: "#,##0.00" } },
    { header: BUDGET_COLUMNS.remark, width: 44 },
  ];
  styleHeader(sheet);
  for (let row = 2; row <= IMPORT_LIMIT + 1; row++) {
    for (const col of [1, 2, 3, 5]) sheet.getCell(row, col).protection = { locked: false };
    for (const col of [2, 3])
      sheet.getCell(row, col).dataValidation = {
        type: "decimal",
        operator: "greaterThan",
        allowBlank: true,
        formulae: [0],
        showErrorMessage: true,
        errorTitle: col === 2 ? BUDGET_COLUMNS.quantity : BUDGET_COLUMNS.price,
        error: "Write a number, such as 1500.",
      };
    const total = sheet.getCell(row, 4);
    total.value = { formula: `IF(OR(B${row}="",C${row}=""),"",B${row}*C${row})`, result: "" };
    total.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF3F4F6" } };
  }
  await sheet.protect("", {
    selectLockedCells: true,
    selectUnlockedCells: true,
    formatColumns: true,
    formatRows: true,
  });

  writeHelp(help, [
    [`${unit}: monthly budget`, ""],
    ["", `Use the ${BUDGET_SHEET} sheet. Write one item on each row, starting on row 2.`],
    ["", `Don't change the headings. Up to ${IMPORT_LIMIT} items in one upload.`],
    ["", "You choose the month when you upload. Nothing is sent until you press Send."],
    ["", ""],
    [BUDGET_COLUMNS.title, "What it is, like Diesel (litres) or Printer toner."],
    [BUDGET_COLUMNS.quantity, "How many. Empty means 1."],
    [`${BUDGET_COLUMNS.price} (${currency})`, "The price of one, numbers only, like 1500."],
    [`${BUDGET_TOTAL} (${currency})`, "Filled in for you: quantity × unit cost."],
    [BUDGET_COLUMNS.remark, "Anything the approver should know. Optional."],
  ]);
  return Buffer.from(await book.xlsx.writeBuffer());
}

/** Reads the filled rows of a budget sheet. The total column is ignored and worked out again. */
export function readBudgetSheet(file: Uint8Array): Promise<TableResult<BudgetColumn>> {
  return readTable(file, {
    sheet: BUDGET_SHEET,
    columns: BUDGET_COLUMNS as Record<BudgetColumn, string>,
    required: ["title", "price"],
    limit: IMPORT_LIMIT,
    noun: "items",
  });
}
