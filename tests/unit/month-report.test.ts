import ExcelJS from "exceljs";
import { unzipSync, strFromU8 } from "fflate";
import { describe, expect, it, vi } from "vitest";
import { receiptPaths, type MonthReport } from "@/features/budgets/month-report";

vi.mock("server-only", () => ({}));
const { monthWorkbook, monthZip } = await import("@/features/budgets/report-export");

const expense = (over: Partial<MonthReport["expenses"][number]>) => ({
  id: crypto.randomUUID(),
  date: "2027-01-05",
  department: "Field",
  description: "Diesel",
  seller: "Total / Ikeja",
  total_minor: 500_000,
  funding: "department" as const,
  status: "accepted",
  receipt_kind: "seller",
  voucher_number: null,
  evidence: "vendor_receipt" as const,
  no_receipt_reason: null,
  quantity: 20,
  by: "Tunde",
  request: "REQ-1",
  files: [{ path: "org/a.jpg", name: "IMG_1.JPG", mime: "image/jpeg", size: 10 }],
  ...over,
});

const report: MonthReport = {
  month: "2027-01-01",
  currency: "NGN",
  variance_pct: 10,
  budget_sent: true,
  units: [
    {
      department: "Field",
      in_budget: true,
      budget_minor: 400_000,
      brought_forward_minor: 300_000,
      released_minor: 400_000,
      confirmed_minor: 300_000,
      given_back_minor: 0,
      spent_minor: 500_000,
      corrections_minor: 0,
      personal_minor: 20_000,
      carried_forward_minor: 200_000,
      report: {
        id: crypto.randomUUID(),
        number: "RPT-1",
        status: "under_review",
        submitted_at: null,
      },
      expenses: 2,
      missing_receipts: 1,
      variances: [
        {
          budgeted_minor: 400_000,
          spent_minor: 500_000,
          flagged: true,
          note: null,
        },
      ],
    },
  ],
  changes: [
    {
      number: "REQ-2",
      title: "Generator",
      department: "Field",
      status: "rejected",
      asked_minor: 900_000,
      approved_minor: null,
      refund_minor: null,
      added_after_budget: false,
      reason: "Not this month",
    },
  ],
  expenses: [
    expense({}),
    expense({
      seller: "Total / Ikeja",
      files: [
        { path: "org/b.pdf", name: "scan.pdf", mime: "application/pdf", size: 10 },
        { path: "org/c", name: "photo.heic", mime: "application/octet-stream", size: 10 },
      ],
    }),
    expense({ evidence: "missing", files: [], no_receipt_reason: "Lost it", seller: "Kiosk" }),
  ],
};

describe("the monthly report", () => {
  it("names receipts by unit, row, date and seller, safely and without clashes", () => {
    const paths = receiptPaths(report.expenses);
    expect([...paths.values()].flat().map((p) => p.path)).toEqual([
      "Receipts/Field/1_2027-01-05_Total-Ikeja.jpg",
      "Receipts/Field/2_2027-01-05_Total-Ikeja.pdf",
      "Receipts/Field/2_2027-01-05_Total-Ikeja.heic",
    ]);
    expect(
      receiptPaths([expense({}), expense({})])
        .values()
        .toArray()[1][0].path,
    ).toBe("Receipts/Field/2_2027-01-05_Total-Ikeja.jpg");
  });

  it("holds every unit's money, then each unit's expenses on its own tab", async () => {
    const links = receiptPaths(report.expenses);
    const quiet = {
      ...report.units[0],
      department: "Security",
      in_budget: false,
      budget_minor: 0,
      brought_forward_minor: 0,
      released_minor: 0,
      confirmed_minor: 0,
      spent_minor: 0,
      personal_minor: 0,
      carried_forward_minor: 0,
      report: null,
      expenses: 0,
      missing_receipts: 0,
      variances: [],
    };
    const file = await monthWorkbook({ ...report, units: [...report.units, quiet] }, links, {
      organisation: "ACAEDF",
      preparedBy: "Bola",
      preparedOn: "2027-02-06",
    });
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(file as unknown as ArrayBuffer);
    expect(book.worksheets.map((w) => w.name)).toEqual(["Summary", "Field", "Security"]);
    const summary = book.getWorksheet("Summary")!;
    expect(summary.getCell("A2").value).toBe("Monthly financial report · January 2027");
    expect(summary.getRow(5).values).toEqual([
      ,
      "S/N",
      "Unit",
      "Funds received (NGN)",
      "Paid from unit funds (NGN)",
      "Paid with staff's own money (NGN)",
      "Total spent (NGN)",
      "Number of payments",
      "Without a receipt",
      "Remarks",
    ]);
    expect(summary.getRow(6).values).toEqual([
      ,
      1,
      { text: "Field", hyperlink: "#'Field'!A1" },
      4000,
      5000,
      200,
      { formula: "D6+E6", result: 5200 },
      2,
      1,
      "Unit report under review; Some funds not yet confirmed as received",
    ]);
    expect(summary.getRow(7).getCell(2).value).toMatchObject({ text: "Security" });
    expect(summary.getRow(7).getCell(9).value).toBe("Unit report not started");
    expect(summary.getRow(8).getCell(6).value).toMatchObject({
      formula: "SUM(F6:F7)",
      result: 5200,
    });
    const sheetText = summary.getSheetValues().flat().join(" ");
    expect(sheetText).toContain("Prepared by (HR)");
    expect(sheetText).toContain("Approved by (Director of Child Development)");
    for (const word of ["budget", "Budget", "carried", "forward", "Executive", "Finance"])
      expect(sheetText).not.toContain(word);

    const field = book.getWorksheet("Field")!;
    expect(field.getCell("A2").value).toBe("Field · Monthly financial report · January 2027");
    expect(field.getRow(5).getCell(8).value).toBe("Evidence");
    expect(field.getRow(6).getCell(8).value).toBe("Voucher / Receipt");
    expect(field.getRow(7).values).toEqual([
      ,
      1,
      new Date("2027-01-05T00:00:00Z"),
      "Diesel",
      "Total / Ikeja",
      20,
      5000,
      "Unit funds",
      { text: "Receipt", hyperlink: "Receipts/Field/1_2027-01-05_Total-Ikeja.jpg" },
    ]);
    expect(field.getRow(9).getCell(8).value).toBe("No receipt");
    expect(field.getRow(9).getCell(9).value).toBe("Lost it");
    expect(field.getRow(10).getCell(6).value).toMatchObject({
      formula: "SUM(F7:F9)",
      result: 15000,
    });

    const security = book.getWorksheet("Security")!;
    expect(security.getRow(7).getCell(2).value).toBe("No payments this month.");
    expect(security.getRow(8).getCell(6).value).toBe(0);
  });

  it("zips the workbook with every receipt, and notes one that can't be read", async () => {
    const files = [...receiptPaths(report.expenses).values()].flat();
    const stream = monthZip("Report.xlsx", new Uint8Array([1, 2, 3]), files, async (source) =>
      source === "org/c" ? null : new TextEncoder().encode(source),
    );
    const zipped = new Uint8Array(await new Response(stream).arrayBuffer());
    const entries = unzipSync(zipped);
    expect(Object.keys(entries)).toEqual([
      "Report.xlsx",
      "Receipts/Field/1_2027-01-05_Total-Ikeja.jpg",
      "Receipts/Field/2_2027-01-05_Total-Ikeja.pdf",
      "Receipts/Field/2_2027-01-05_Total-Ikeja.heic.missing.txt",
    ]);
    expect(strFromU8(entries["Receipts/Field/2_2027-01-05_Total-Ikeja.pdf"])).toBe("org/b.pdf");
    expect([...entries["Report.xlsx"]]).toEqual([1, 2, 3]);
  });
});
