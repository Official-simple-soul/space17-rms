import ExcelJS from "exceljs";
import { describe, expect, it, vi } from "vitest";
import {
  budgetAmount,
  stageOf,
  summarise,
  type Budget,
  type BudgetItem,
} from "@/features/budgets/schema";

vi.mock("server-only", () => ({}));
const { budgetWorkbook } = await import("@/features/budgets/export");

const item = (over: Partial<BudgetItem>): BudgetItem => ({
  id: crypto.randomUUID(),
  number: "REQ-1",
  title: "Fuel",
  purpose: "Field trips",
  status: "pending",
  provision: "money",
  department: "Field",
  category: null,
  requester: "Ada",
  needed_by: null,
  supplier: null,
  submitted_at: null,
  total_minor: 100_000,
  approved_minor: null,
  added_after_budget: false,
  lines: [
    {
      description: "Fuel",
      quantity: 2,
      unit_price_minor: 50_000,
      line_total_minor: 100_000,
      approved_minor: null,
    },
  ],
  ...over,
});

describe("a month's budget", () => {
  it("sorts each status into approved, waiting or out", () => {
    expect(stageOf("paid")).toBe("approved");
    expect(stageOf("refunded")).toBe("approved");
    expect(stageOf("returned")).toBe("waiting");
    expect(stageOf("cancelled")).toBe("dropped");
    expect(stageOf("rejected")).toBe("dropped");
  });

  it("counts what was approved once agreed, what was asked until then", () => {
    expect(budgetAmount(item({ status: "approved", approved_minor: 80_000 }))).toBe(80_000);
    expect(budgetAmount(item({ status: "pending" }))).toBe(100_000);
    expect(budgetAmount(item({ status: "rejected" }))).toBe(0);
  });

  it("totals each unit, largest first, leaving out what was taken out", () => {
    const { departments, totals } = summarise([
      item({ status: "approved", approved_minor: 80_000 }),
      item({ status: "pending", added_after_budget: true }),
      item({ status: "rejected" }),
      item({ department: "Admin", status: "approved", total_minor: 500_000 }),
    ]);
    expect(departments.map((d) => d.department)).toEqual(["Admin", "Field"]);
    expect(departments[1]).toMatchObject({
      items: 2,
      approved: 80_000,
      waiting: 100_000,
      total: 180_000,
      dropped: 1,
      added: 1,
    });
    expect(totals).toMatchObject({ items: 3, total: 680_000, waiting: 100_000 });
  });
});

describe("the budget Excel file", () => {
  const budget: Budget = {
    month: "2027-01-01",
    months: [],
    can_send: true,
    due_date: "2026-12-20",
    currency: "NGN",
    sends: [],
    items: [
      item({ status: "approved", approved_minor: 100_000, title: "=HYPERLINK(1)" }),
      item({
        status: "pending",
        department: "Admin",
        title: "Office",
        total_minor: 30_000,
        lines: [
          {
            description: "Pens",
            quantity: 10,
            unit_price_minor: 1_000,
            line_total_minor: 10_000,
            approved_minor: null,
          },
          {
            description: "Paper",
            quantity: 2,
            unit_price_minor: 10_000,
            line_total_minor: 20_000,
            approved_minor: null,
          },
        ],
      }),
      item({ status: "cancelled", title: "Withdrawn" }),
    ],
  };

  it("has a summary per unit and one row per item line", async () => {
    const { file, rows } = await budgetWorkbook(budget, {
      organisation: "ACAEDF",
      preparedBy: "Bola",
      preparedOn: "2026-12-18",
    });
    expect(rows).toBe(3);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(file as unknown as ArrayBuffer);
    const summary = book.getWorksheet("Summary")!;
    expect(summary.getCell("A1").value).toBe("ACAEDF");
    expect(summary.getCell("A2").value).toBe("Budget for January 2027");
    const values = summary.getSheetValues().map((r) => (Array.isArray(r) ? r.slice(1) : []));
    expect(values).toContainEqual(["Field", 1, 1000, 0, 1000]);
    expect(values).toContainEqual(["Total", 2, 1000, 300, 1300]);

    const items = book.getWorksheet("Items")!;
    const titles = items.getColumn(3).values.slice(2);
    expect(titles.slice(0, 3)).toEqual(["'=HYPERLINK(1): Fuel", "Office: Pens", "Office: Paper"]);
    expect(items.getColumn(10).values.slice(2, 5)).toEqual([
      "Approved",
      "Waiting for approval",
      "Waiting for approval",
    ]);
    expect(titles).not.toContain("Withdrawn");
  });
});
