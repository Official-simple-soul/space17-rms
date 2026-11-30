import { isDate } from "@/lib/data-view";
import { formatMoney, parseMoney } from "@/lib/format";

/** The most rows one upload may add. */
export const IMPORT_LIMIT = 200;

export const COLUMNS = {
  date: "Date",
  description: "What it was for",
  seller: "Seller",
  phone: "Seller's phone (optional)",
  category: "Category",
  department: "Department",
  amount: "Amount",
  funding: "Paid with",
  receipt: "Has a receipt?",
  kind: "Receipt type",
  voucher: "Voucher number",
  reason: "Why no receipt",
} as const;
export type Column = keyof typeof COLUMNS;
export const FUNDING_CHOICES = ["Department funds", "Personal money"] as const;
export const RECEIPT_CHOICES = ["Yes", "No"] as const;
export const KIND_CHOICES = ["Seller's receipt", "Our voucher"] as const;

/** A cell as read from the sheet. */
export type Cell = string | number | boolean | Date | null;
export type SheetRow = { row: number; cells: Partial<Record<Column, Cell>> };

type Named = { id: string; name: string };
export type ImportChoices = {
  categories: (Named & { departments: string[] })[];
  /** Departments the person may add expenses to. */
  departments: Named[];
};

export type ImportRow = {
  row: number;
  date: string;
  description: string;
  seller: string;
  phone: string;
  category: Named | null;
  department: Named | null;
  amountMinor: number;
  funding: "department" | "personal";
  noReceipt: boolean;
  receiptKind: "seller" | "voucher" | null;
  voucher: string;
  reason: string;
  errors: string[];
};

const text = (cell: Cell | undefined) =>
  cell == null ? "" : cell instanceof Date ? cell.toISOString().slice(0, 10) : String(cell).trim();
const plain = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
const same = (a: string, b: string) => plain(a) === plain(b);
const pad = (n: number) => String(n).padStart(2, "0");

/** Reads a date written as a date cell, an Excel day number, 2026-10-31 or 31/10/2026. */
export function readDate(cell: Cell | undefined): string | null {
  if (cell instanceof Date)
    return Number.isNaN(cell.getTime()) ? null : cell.toISOString().slice(0, 10);
  if (typeof cell === "number") {
    if (!Number.isInteger(cell) || cell < 1 || cell > 100_000) return null;
    return new Date(Date.UTC(1899, 11, 30) + cell * 86_400_000).toISOString().slice(0, 10);
  }
  const value = text(cell);
  if (isDate(value)) return value;
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(value);
  if (!dmy) return null;
  const date = `${dmy[3]}-${pad(Number(dmy[2]))}-${pad(Number(dmy[1]))}`;
  return isDate(date) ? date : null;
}

/** Reads an amount such as 1500, "1,500.50" or "₦1,500" into minor units. */
export function readAmount(cell: Cell | undefined): number | null {
  if (typeof cell === "number") {
    const minor = Math.round(cell * 100);
    return Number.isSafeInteger(minor) && Math.abs(cell * 100 - minor) < 1e-6 ? minor : null;
  }
  return parseMoney(text(cell).replace(/^(NGN|N)\s*/i, ""));
}

const isBlank = (r: SheetRow) => Object.values(r.cells).every((c) => text(c ?? null) === "");

/** Checks each filled row the way the expense form does, so problems are shown before anything is saved. */
export function checkRows(
  rows: SheetRow[],
  choices: ImportChoices,
  today: string,
  /** From this amount, in kobo, a receipt is required. */
  receiptFrom: number,
): ImportRow[] {
  const only = choices.departments.length === 1 ? choices.departments[0] : null;
  return rows
    .filter((r) => !isBlank(r))
    .map(({ row, cells }) => {
      const errors: string[] = [];
      const date = readDate(cells.date);
      if (!text(cells.date)) errors.push("Add the date.");
      else if (!date) errors.push("Write the date like 31/10/2026.");
      else if (date > today) errors.push("The date can't be in the future.");
      else if (Date.parse(today) - Date.parse(date) > 366 * 86_400_000)
        errors.push("The date must be within the last year.");

      const description = text(cells.description).slice(0, 200);
      if (description.length < 3) errors.push("Say what it was for.");
      const seller = text(cells.seller).slice(0, 120);
      if (seller.length < 2) errors.push("Say who you bought from.");
      const phone = text(cells.phone);
      if (phone && !/^\+?[0-9 ()-]{7,20}$/.test(phone))
        errors.push("Check the seller's phone, or leave it blank.");

      const departmentName = text(cells.department);
      const department =
        choices.departments.find((d) => same(d.name, departmentName)) ??
        (departmentName ? null : only);
      if (!department)
        errors.push(
          departmentName
            ? `"${departmentName}" isn't one of your departments.`
            : "Choose the department.",
        );

      const categoryName = text(cells.category);
      const category = choices.categories.find((c) => same(c.name, categoryName)) ?? null;
      if (!categoryName) errors.push("Choose a category.");
      else if (!category) errors.push(`"${categoryName}" isn't a category you can use.`);
      else if (department && !category.departments.includes(department.id))
        errors.push(`${department.name} can't use the category "${category.name}".`);

      const amount = readAmount(cells.amount);
      if (!text(cells.amount)) errors.push("Add the amount.");
      else if (!amount || amount <= 0 || amount > 100_000_000_000)
        errors.push("Write the amount as a number, such as 1500.");

      const paid = text(cells.funding);
      const funding = /^personal|^my own|^own/i.test(paid)
        ? "personal"
        : /^department/i.test(paid)
          ? "department"
          : null;
      if (!funding) errors.push("Choose Department funds or Personal money under Paid with.");

      const answer = text(cells.receipt);
      const hasReceipt = /^(yes|y|true)$/i.test(answer)
        ? true
        : /^(no|n|false)$/i.test(answer)
          ? false
          : null;
      const reason = text(cells.reason).slice(0, 500);
      const kindText = text(cells.kind);
      const receiptKind = /voucher/i.test(kindText)
        ? "voucher"
        : /seller|shop|vendor/i.test(kindText)
          ? "seller"
          : null;
      const voucher = text(cells.voucher).replace(/^0+(?=\d)/, "");
      if (hasReceipt === null) errors.push("Answer Yes or No under Has a receipt?");
      else if (!hasReceipt) {
        if (amount && amount >= receiptFrom)
          errors.push(
            `A receipt is needed from ${formatMoney(receiptFrom)}. Answer Yes and add it after uploading.`,
          );
        if (reason.length < 5) errors.push("Say why there is no receipt.");
      } else if (!receiptKind)
        errors.push("Choose Seller's receipt or Our voucher under Receipt type.");
      else if (receiptKind === "voucher" && !/^[0-9]{1,9}$/.test(voucher))
        errors.push("Add the voucher number.");

      return {
        row,
        date: date ?? "",
        description,
        seller,
        phone,
        category: category && { id: category.id, name: category.name },
        department,
        amountMinor: amount ?? 0,
        funding: funding ?? "department",
        noReceipt: hasReceipt === false,
        receiptKind: hasReceipt === false ? null : receiptKind,
        voucher: hasReceipt !== false && receiptKind === "voucher" ? voucher : "",
        reason: hasReceipt === false ? reason : "",
        errors,
      };
    });
}
