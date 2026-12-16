import { mkdirSync, writeFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { describe, expect, it, vi } from "vitest";
import type { ReportDetail } from "@/features/reports/schema";

vi.mock("server-only", () => ({}));
const { reportPdf, reportWorkbook } = await import("@/features/reports/export");

const line = (n: number, description: string) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  description,
  seller: "Mama Nkechi, stall 14",
  date: "2026-10-0" + n,
  total_minor: 150000 * n,
  funding: "department" as const,
  status: "locked" as const,
  evidence: n === 1 ? ("vendor_receipt" as const) : ("missing" as const),
  flags: [],
  by: "Tunde",
  category: "Food",
  thread: null,
  can_message: false,
});
const report = {
  id: "00000000-0000-4000-8000-000000000009",
  org_id: "00000000-0000-4000-8000-000000000008",
  number: "RPT-2026-0004",
  status: "approved",
  lock_version: 3,
  month: "2026-10-01",
  due_date: "2026-11-05",
  overdue: false,
  started: true,
  month_over: true,
  department: { id: "00000000-0000-4000-8000-000000000007", name: "Kitchen" },
  currency: "NGN",
  submitted_by: "Halima",
  submitted_at: "2026-11-02T10:00:00Z",
  summary: "Rice prices went up this month, so we bought in bulk at the start.",
  lines: [line(1, "Rice for lunch"), line(2, '=HYPERLINK("x") pepper')],
  attachments: [],
  waiting: 0,
  events: [],
  can_edit: false,
  can_review: false,
  own_report: false,
  open_questions: 0,
  decided_by: "Femi",
  decided_at: "2026-11-03T10:00:00Z",
  adjustments: [
    {
      id: "00000000-0000-4000-8000-000000000006",
      amount_minor: -50000,
      reason: "Counted twice",
      status: "approved",
      proposed_by: "Femi",
      proposed_at: "2026-11-04T10:00:00Z",
      decided_by: "Ada",
      decided_at: "2026-11-04T11:00:00Z",
      decision_note: null,
      can_decide: false,
    },
  ],
  adjusted_minor: -50000,
  can_adjust: false,
  period_closed: true,
  voucher_gaps: [],
  explained_gaps: [],
  can_explain_gaps: false,
  budget: null,
  can_explain_variances: false,
} as ReportDetail;

describe("report downloads", () => {
  it("has a summary, the lines and corrections, with formulas made harmless", async () => {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(
      (await reportWorkbook(report, "Hope House", "Femi", "Africa/Lagos")) as never,
    );
    expect(book.worksheets.map((w) => w.name)).toEqual([
      "Summary",
      "Expenses",
      "Corrections",
      "About",
    ]);
    const lines = book.getWorksheet("Expenses")!;
    expect(lines.getCell("F2").value).toBe(1500);
    expect(lines.getCell("B3").value).toBe(`'=HYPERLINK("x") pepper`);
    const summary = book.getWorksheet("Summary")!;
    const values = summary.getSheetValues().flat().filter(Boolean);
    expect(values).toContain(4000);
  });
  it("prints as a PDF", async () => {
    const pdf = await reportPdf(report, "Hope House", "Femi", "Africa/Lagos");
    expect(Buffer.from(pdf.subarray(0, 5)).toString()).toBe("%PDF-");
    mkdirSync("test-results", { recursive: true });
    writeFileSync("test-results/report-sample.pdf", pdf);
  });
});
