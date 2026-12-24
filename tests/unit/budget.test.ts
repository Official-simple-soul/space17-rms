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
const { budgetWorkbook, tabName } = await import("@/features/budgets/export");

const item = (over: Partial<BudgetItem>): BudgetItem => ({
  id: crypto.randomUUID(),
  number: "REQ-1",
  title: "Fuel",
  purpose: "Field trips",
  status: "pending",
  provision: "money",
  department: "Field",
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
      item({ status: "rejected", department: "Security", title: "Dogs" }),
    ],
  };

  const open = async (b: Budget) => {
    const { file, rows } = await budgetWorkbook(b, {
      organisation: "ACAEDF",
      preparedBy: "Bola",
      preparedOn: "2026-12-18",
    });
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(file as unknown as ArrayBuffer);
    return { book, rows };
  };
  const result = (v: ExcelJS.CellValue) =>
    v && typeof v === "object" && "result" in v ? v.result : v;

  it("has a summary of every unit, linked to its tab", async () => {
    const { book, rows } = await open(budget);
    expect(rows).toBe(3);
    expect(book.worksheets.map((w) => w.name)).toEqual(["Summary", "Field", "Admin"]);
    const summary = book.getWorksheet("Summary")!;
    expect(summary.getCell("A1").value).toBe("ACAEDF");
    expect(summary.getCell("A2").value).toBe("Monthly budget · January 2027");
    expect(summary.getRow(5).getCell(2).value).toBe("Unit");
    expect(summary.getRow(6).getCell(2).value).toEqual({ text: "Field", hyperlink: "#'Field'!A1" });
    expect(summary.getRow(6).getCell(6).value).toBe(1000);
    expect(summary.getRow(7).getCell(2).value).toMatchObject({ text: "Admin" });
    const total = summary.getRow(8);
    expect(total.getCell(2).value).toBe("Total");
    expect(total.getCell(6).value).toMatchObject({ formula: "SUM(F6:F7)", result: 1300 });
    expect([4, 5, 6].map((c) => result(total.getCell(c).value))).toEqual([1000, 300, 1300]);
    expect(summary.pageSetup).toMatchObject({ fitToWidth: 1, orientation: "portrait" });
  });

  it("lists each unit's items on its own tab, with a total", async () => {
    const { book } = await open(budget);
    const field = book.getWorksheet("Field")!;
    expect(field.getCell("A2").value).toBe("Field · Budget for January 2027");
    expect(field.getRow(5).values).toEqual([
      ,
      "S/N",
      "Ref",
      "Item",
      "Qty",
      "Unit cost (NGN)",
      "Total cost (NGN)",
      "Remark",
      "Status",
      "Added after sending",
    ]);
    expect(field.getRow(6).values).toEqual([
      ,
      1,
      "REQ-1",
      "'=HYPERLINK(1): Fuel",
      2,
      500,
      1000,
      "Field trips",
      "Approved",
    ]);
    const admin = book.getWorksheet("Admin")!;
    expect([6, 7].map((r) => admin.getRow(r).getCell(3).value)).toEqual([
      "Office: Pens",
      "Office: Paper",
    ]);
    expect(admin.getRow(6).getCell(8).value).toBe("Pending approval");
    expect(admin.getRow(8).getCell(6).value).toMatchObject({ formula: "SUM(F6:F7)", result: 300 });
    expect(admin.pageSetup).toMatchObject({ orientation: "landscape", fitToWidth: 1 });
  });

  it("leaves out the default remark and units with nothing in the budget", async () => {
    const { book } = await open({
      ...budget,
      items: [item({ purpose: "Budget item", status: "approved" })],
    });
    expect(book.worksheets.map((w) => w.name)).toEqual(["Summary", "Field"]);
    expect(book.getWorksheet("Field")!.getRow(6).getCell(7).value).toBeNull();
  });

  it("lists every unit, even one with nothing this month, for HR and the director to sign", async () => {
    const { file } = await budgetWorkbook(budget, {
      organisation: "ACAEDF",
      preparedBy: "Bola",
      preparedOn: "2026-12-18",
      units: ["Admin", "Field", "Security"],
    });
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(file as unknown as ArrayBuffer);
    expect(book.worksheets.map((w) => w.name)).toEqual(["Summary", "Field", "Admin", "Security"]);
    const summary = book.getWorksheet("Summary")!;
    expect(summary.getRow(8).getCell(2).value).toMatchObject({ text: "Security" });
    expect(summary.getRow(8).getCell(6).value).toBe(0);
    expect(summary.getRow(9).getCell(6).value).toMatchObject({
      formula: "SUM(F6:F8)",
      result: 1300,
    });
    const text = summary.getSheetValues().flat().join(" ");
    expect(text).toContain("Prepared by (HR)");
    expect(text).toContain("Approved by (Director of Child Development)");
    expect(book.getWorksheet("Security")!.getRow(6).getCell(2).value).toBe(
      "Nothing in this month's budget.",
    );
  });

  it("makes tab names Excel accepts", () => {
    const taken = new Set(["summary"]);
    expect(tabName("Food/Nutrition [Main]", taken)).toBe("Food Nutrition Main");
    expect(tabName("Summary", taken)).toBe("Summary (2)");
    expect(tabName("Child Development, Rescue and Reunification", taken)).toBe(
      "Child Development, Rescue",
    );
    expect(tabName("Food, Nutrition & Care Assist Unit", taken)).toBe(
      "Food, Nutrition & Care Assist",
    );
    expect(tabName("Food, Nutrition & Care Assist Unit", taken)).toBe(
      "Food, Nutrition & Care Assi (2)",
    );
    expect(tabName("Art/Media Unit", taken)).toBe("Art Media Unit");
  });
});
