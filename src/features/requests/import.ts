import { readAmount, readDate, type Cell } from "@/features/expenses/import";
import { parseQuantity } from "@/lib/line-items";
import { PRIORITY_REASON_MAX, type Priority, type Provision, type RequestOptions } from "./schema";

/** The most requests one upload may send. */
export const IMPORT_LIMIT = 200;

export const COLUMNS = {
  title: "What you need",
  purpose: "Why you need it",
  department: "Department",
  provision: "How",
  quantity: "Quantity",
  price: "Unit cost",
  neededBy: "Needed by (optional)",
  supplier: "Preferred supplier (optional)",
  priority: "Priority (optional)",
  priorityReason: "Why it's urgent",
} as const;
export type Column = keyof typeof COLUMNS;
export const PROVISION_CHOICES = ["Give me the money", "Provide it for me"] as const;

export const PRIORITY_CHOICES = ["Urgent", "Normal", "Can wait"] as const;

export type SheetRow = { row: number; cells: Partial<Record<Column, Cell>> };

type Named = { id: string; name: string };
export type ImportRow = {
  row: number;
  title: string;
  purpose: string;
  department: Named | null;
  provision: Provision;
  quantity: number;
  unitPriceMinor: number;
  totalMinor: number;
  neededBy: string;
  supplier: string;
  priority: Priority;
  priorityReason: string;
  errors: string[];
};

const text = (cell: Cell | undefined) =>
  cell == null ? "" : cell instanceof Date ? cell.toISOString().slice(0, 10) : String(cell).trim();
const same = (a: string, b: string) =>
  a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();

/** Reads "How" generously; empty means the money. */
export function readProvision(cell: Cell | undefined): Provision | null {
  const value = text(cell);
  if (!value || /money|cash|give me/i.test(value)) return "money";
  if (/provide|buy it|item/i.test(value)) return "provide";
  return null;
}

/** Reads "Priority" generously; empty means normal. */
export function readPriority(cell: Cell | undefined): Priority | null {
  const value = text(cell).toLowerCase();
  if (!value || value === "normal") return "normal";
  if (value === "urgent") return "urgent";
  if (value === "can wait" || value === "low") return "low";
  return null;
}

/** Checks each filled row the way the request form does, so problems show before anything is sent. */
export function checkRows(rows: SheetRow[], options: RequestOptions, today: string): ImportRow[] {
  const only = options.departments.length === 1 ? options.departments[0] : null;
  return rows
    .filter((r) => Object.values(r.cells).some((c) => text(c ?? null) !== ""))
    .map(({ row, cells }) => {
      const errors: string[] = [];
      const title = text(cells.title).slice(0, 120);
      if (title.length < 2) errors.push("Say what you need.");
      const purpose = text(cells.purpose).slice(0, 2000);
      if (purpose.length < 2) errors.push("Say why you need it.");

      const departmentName = text(cells.department);
      const department =
        options.departments.find((d) => same(d.name, departmentName)) ??
        (departmentName ? null : only);
      if (!department)
        errors.push(
          departmentName
            ? `"${departmentName}" isn't one of your departments.`
            : "Choose the department.",
        );
      else if (!department.approvers.length)
        errors.push(`No one can approve requests for ${department.name} yet. Ask an admin.`);

      const provision = readProvision(cells.provision);
      if (!provision) errors.push(`Choose ${PROVISION_CHOICES.join(" or ")} under How.`);

      const quantityText = text(cells.quantity);
      const quantity = quantityText ? parseQuantity(quantityText) : 1;
      if (!quantity || quantity > 100_000)
        errors.push("Write the quantity as a number, such as 2.");

      const priceText = text(cells.price);
      const price = priceText ? readAmount(cells.price) : 0;
      if (price === null || price < 0 || price > 100_000_000_000)
        errors.push("Write the unit cost as a number, such as 1500.");
      else if (!price && provision !== "provide") errors.push("Add the unit cost.");

      const neededText = text(cells.neededBy);
      const neededBy = neededText ? readDate(cells.neededBy) : "";
      if (neededBy === null) errors.push("Write the needed-by date like 31/12/2026.");
      else if (neededBy && neededBy < today) errors.push("The needed-by date has passed.");

      const supplier = text(cells.supplier).slice(0, 120);
      const priority = readPriority(cells.priority);
      if (!priority) errors.push("Choose Urgent, Normal or Can wait under Priority.");
      const priorityReason =
        priority === "urgent" ? text(cells.priorityReason).slice(0, PRIORITY_REASON_MAX) : "";
      if (priority === "urgent" && priorityReason.length < 5) errors.push("Say why it's urgent.");
      const unitPriceMinor = price ?? 0;
      return {
        row,
        title,
        purpose,
        department: department && { id: department.id, name: department.name },
        provision: provision ?? "money",
        quantity: quantity ?? 0,
        unitPriceMinor,
        // Matches the database: quantity × price, rounded to the nearest minor unit.
        totalMinor: Math.round((quantity ?? 0) * unitPriceMinor),
        neededBy: neededBy ?? "",
        supplier,
        priority: priority ?? "normal",
        priorityReason,
        errors,
      };
    });
}

/** The monthly budget template: always money, the unit comes from who sends it. */
export const BUDGET_COLUMNS = {
  title: "Item",
  quantity: "Quantity",
  price: "Unit cost",
  remark: "Remark (optional)",
} as const;
export type BudgetColumn = keyof typeof BUDGET_COLUMNS;
/** Worked out in the sheet and never read back: the total is always quantity × unit cost. */
export const BUDGET_TOTAL = "Total cost";
export type BudgetSheetRow = { row: number; cells: Partial<Record<BudgetColumn, Cell>> };

/** Checks a unit's budget rows. The remark, if any, is kept as the item's note. */
export function checkBudgetRows(
  rows: BudgetSheetRow[],
  unit: RequestOptions["departments"][number],
): ImportRow[] {
  return rows
    .filter((r) => Object.values(r.cells).some((c) => text(c ?? null) !== ""))
    .map(({ row, cells }) => {
      const errors: string[] = [];
      const title = text(cells.title).slice(0, 120);
      if (title.length < 2) errors.push("Say what the item is.");
      if (!unit.approvers.length)
        errors.push(`No one can approve requests for ${unit.name} yet. Ask an admin.`);

      const quantityText = text(cells.quantity);
      const quantity = quantityText ? parseQuantity(quantityText) : 1;
      if (!quantity || quantity > 100_000)
        errors.push("Write the quantity as a number, such as 2.");

      const priceText = text(cells.price);
      const price = priceText ? readAmount(cells.price) : 0;
      if (price === null || price < 0 || price > 100_000_000_000)
        errors.push("Write the unit cost as a number, such as 1500.");
      else if (!price) errors.push("Add the unit cost.");

      const unitPriceMinor = price ?? 0;
      return {
        row,
        title,
        purpose: text(cells.remark).slice(0, 2000) || "Budget item",
        department: { id: unit.id, name: unit.name },
        provision: "money" as const,
        quantity: quantity ?? 0,
        unitPriceMinor,
        totalMinor: Math.round((quantity ?? 0) * unitPriceMinor),
        neededBy: "",
        supplier: "",
        // Kept off the budget sheet; an approver can still change it.
        priority: "normal" as const,
        priorityReason: "",
        errors,
      };
    });
}
