import ExcelJS from "exceljs";
import { unzipSync, strFromU8 } from "fflate";
import { describe, expect, it, vi } from "vitest";
import { changeOf, notesOf, receiptPaths, type MonthReport } from "@/features/budgets/month-report";

vi.mock("server-only", () => ({}));
const { monthWorkbook, monthZip } = await import("@/features/budgets/report-export");

const expense = (over: Partial<MonthReport["expenses"][number]>) => ({
  id: crypto.randomUUID(),
  date: "2027-01-05",
  department: "Field",
  category: "Fuel",
  description: "Diesel",
  seller: "Total / Ikeja",
  total_minor: 500_000,
  funding: "department" as const,
  status: "accepted",
  receipt_kind: "seller",
  voucher_number: null,
  evidence: "vendor_receipt" as const,
  no_receipt_reason: null,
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
          category: "Fuel",
          budgeted_minor: 400_000,
          spent_minor: 500_000,
          flagged: true,
          note: "Prices rose",
        },
        {
          category: "Stationery",
          budgeted_minor: 0,
          spent_minor: 10_000,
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
  it("names receipts by unit, date and seller, safely and without clashes", () => {
    const paths = receiptPaths(report.expenses);
    expect([...paths.values()].flat().map((p) => p.path)).toEqual([
      "Receipts/Field/2027-01-05_Total-Ikeja.jpg",
      "Receipts/Field/2027-01-05_Total-Ikeja.pdf",
      "Receipts/Field/2027-01-05_Total-Ikeja.heic",
    ]);
    expect(
      receiptPaths([expense({}), expense({})])
        .values()
        .toArray()[1][0].path,
    ).toBe("Receipts/Field/2027-01-05_Total-Ikeja_2.jpg");
  });

  it("says what changed and what to note", () => {
    expect(changeOf(report.changes[0])).toBe("Not approved");
    expect(changeOf({ ...report.changes[0], status: "paid", approved_minor: 500_000 })).toBe(
      "Approved for less",
    );
    expect(notesOf(report)).toEqual([
      "Field: monthly report is with finance.",
      "Field: 1 expense has no receipt; the reason is on the Expenses sheet.",
      "Field: staff paid 200.00 NGN from their own money, repaid separately; it is not in Spent.",
      "Field: some money given is not yet confirmed as received by staff.",
      "Field: Stationery differs from the budget and has no reason yet.",
    ]);
  });

  it("holds the money, the comparison, the changes and linked receipts", async () => {
    const links = receiptPaths(report.expenses);
    const file = await monthWorkbook(report, links, {
      organisation: "ACAEDF",
      preparedBy: "Bola",
      preparedOn: "2027-02-06",
    });
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(file as unknown as ArrayBuffer);
    expect(book.worksheets.map((w) => w.name)).toEqual([
      "Summary",
      "Budget vs Actual",
      "Changes to budget",
      "Expenses",
      "Notes",
    ]);
    const summary = book.getWorksheet("Summary")!;
    expect(summary.getCell("A2").value).toBe("Monthly report for January 2027");
    const rows = summary.getSheetValues().map((r) => (Array.isArray(r) ? r.slice(1) : []));
    expect(rows).toContainEqual(["Field", "With Finance", 4000, 3000, 4000, 5000, 0, 2000]);

    const bva = book.getWorksheet("Budget vs Actual")!;
    expect(bva.getRow(2).values).toEqual([
      ,
      "Field",
      "Fuel",
      4000,
      5000,
      1000,
      "25%",
      "Yes",
      "Prices rose",
    ]);
    expect(bva.getRow(3).getCell(6).value).toBe("Not budgeted");
    expect(bva.getRow(3).getCell(8).value).toBe("No reason given yet");

    const expenses = book.getWorksheet("Expenses")!;
    expect(expenses.getRow(2).getCell(8).value).toEqual({
      text: "Receipt (open)",
      hyperlink: "Receipts/Field/2027-01-05_Total-Ikeja.jpg",
    });
    expect(expenses.getRow(3).getCell(9).value).toBe(2);
    expect(expenses.getRow(4).getCell(8).value).toBe("No receipt");
    expect(expenses.getRow(4).getCell(10).value).toBe("Lost it");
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
      "Receipts/Field/2027-01-05_Total-Ikeja.jpg",
      "Receipts/Field/2027-01-05_Total-Ikeja.pdf",
      "Receipts/Field/2027-01-05_Total-Ikeja.heic.missing.txt",
    ]);
    expect(strFromU8(entries["Receipts/Field/2027-01-05_Total-Ikeja.pdf"])).toBe("org/b.pdf");
    expect([...entries["Report.xlsx"]]).toEqual([1, 2, 3]);
  });
});
