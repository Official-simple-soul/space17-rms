import { readAmount, readDate, type Cell } from "@/features/expenses/import";
import { parseQuantity } from "@/lib/line-items";
import type { Provision, RequestOptions } from "./schema";

/** The most requests one upload may send. */
export const IMPORT_LIMIT = 200;

export const COLUMNS = {
  title: "What you need",
  purpose: "Why you need it",
  department: "Department",
  category: "Category (optional)",
  provision: "How",
  quantity: "Quantity",
  price: "Unit cost",
  neededBy: "Needed by (optional)",
  supplier: "Preferred supplier (optional)",
} as const;
export type Column = keyof typeof COLUMNS;
export const PROVISION_CHOICES = ["Give me the money", "Provide it for me"] as const;

export type SheetRow = { row: number; cells: Partial<Record<Column, Cell>> };

type Named = { id: string; name: string };
export type ImportRow = {
  row: number;
  title: string;
  purpose: string;
  department: Named | null;
  category: Named | null;
  provision: Provision;
  quantity: number;
  unitPriceMinor: number;
  totalMinor: number;
  neededBy: string;
  supplier: string;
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

      const categoryName = text(cells.category);
      const category = categoryName
        ? (options.categories.find((c) => same(c.name, categoryName)) ?? null)
        : null;
      if (categoryName && !category) errors.push(`"${categoryName}" isn't a category.`);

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
      const unitPriceMinor = price ?? 0;
      return {
        row,
        title,
        purpose,
        department: department && { id: department.id, name: department.name },
        category,
        provision: provision ?? "money",
        quantity: quantity ?? 0,
        unitPriceMinor,
        // Matches the database: quantity × price, rounded to the nearest minor unit.
        totalMinor: Math.round((quantity ?? 0) * unitPriceMinor),
        neededBy: neededBy ?? "",
        supplier,
        errors,
      };
    });
}
