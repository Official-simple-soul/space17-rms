import ExcelJS from "exceljs";
import { describe, expect, it, vi } from "vitest";
import { checkRows, readAmount, readDate, type ImportChoices } from "@/features/expenses/import";

vi.mock("server-only", () => ({}));
const { buildTemplate, readSheet, unpackedSize } = await import("@/features/expenses/sheet");

const choices: ImportChoices = {
  departments: [{ id: "kit", name: "Kitchen" }],
};
const good = {
  date: "2026-11-20",
  description: "Rice for lunch",
  seller: "Mama Nkechi",
  amount: 1500,
  funding: "Unit funds",
  receipt: "Yes",
  kind: "Receipt",
};
const check = (cells: Record<string, unknown>, c = choices) =>
  checkRows([{ row: 2, cells: { ...good, ...cells } as never }], c, "2026-11-25", 2_000_000)[0];

describe("reading cells", () => {
  it("reads dates the ways people write them", () => {
    expect(readDate("31/10/2026")).toBe("2026-10-31");
    expect(readDate("1.2.2026")).toBe("2026-02-01");
    expect(readDate("2026-10-31")).toBe("2026-10-31");
    expect(readDate(new Date(Date.UTC(2026, 9, 31)))).toBe("2026-10-31");
    expect(readDate(46326)).toBe("2026-10-31");
    expect(readDate("31/02/2026")).toBeNull();
    expect(readDate("next week")).toBeNull();
  });
  it("reads amounts into kobo", () => {
    expect(readAmount(1500)).toBe(150000);
    expect(readAmount(1500.5)).toBe(150050);
    expect(readAmount("₦1,500.25")).toBe(150025);
    expect(readAmount("NGN 200")).toBe(20000);
    expect(readAmount(1.234)).toBeNull();
    expect(readAmount("a lot")).toBeNull();
  });
});

describe("checking rows", () => {
  it("accepts a complete row and uses the only department", () => {
    const row = check({});
    expect(row.errors).toEqual([]);
    expect(row).toMatchObject({
      department: { id: "kit" },
      amountMinor: 150000,
    });
  });
  it("matches names whatever the case", () => {
    expect(
      check({
        funding: "personal money",
        receipt: "no",
        reason: "Market seller",
      }),
    ).toMatchObject({ errors: [], funding: "personal", noReceipt: true });
  });
  it("explains each problem in plain words", () => {
    const row = check({
      date: "2026-12-01",
      description: "",
      amount: "",
      receipt: "No",
    });
    expect(row.errors).toEqual([
      "The date can't be in the future.",
      "Say what it was for.",
      "Add the amount.",
      "Say why there is no receipt.",
    ]);
  });
  it("asks for the department when the person is in several", () => {
    const several = {
      ...choices,
      departments: [...choices.departments, { id: "fld", name: "Field" }],
    };
    expect(check({}, several).errors).toEqual(["Choose the unit."]);
    expect(check({ department: "Store" }, several).errors).toEqual([
      `"Store" isn't one of your units.`,
    ]);
    expect(check({ department: "kitchen" }, several).errors).toEqual([]);
  });
  it("needs a receipt from the set amount, but not a voucher number", () => {
    expect(check({ amount: 20000, receipt: "No", reason: "Market stall" }).errors).toEqual([
      "A receipt is needed from ₦20,000.00. Answer Yes and add it after uploading.",
    ]);
    expect(check({ kind: "" }).errors).toEqual(["Choose Receipt or Voucher under Receipt type."]);
    expect(check({ kind: "Voucher" })).toMatchObject({ errors: [], receiptKind: "voucher" });
  });
  it("lets anything bought in the grace period go without a receipt", () => {
    const row = (date: string) =>
      checkRows(
        [
          {
            row: 2,
            cells: { ...good, date, amount: 50000, receipt: "No", reason: "None given" } as never,
          },
        ],
        choices,
        "2027-01-05",
        2_000_000,
        "2027-01-01",
      )[0].errors;
    expect(row("2026-12-31")).toEqual([]);
    expect(row("2027-01-02")).toHaveLength(1);
  });
  it("still reads sheets filled in with the old words", () => {
    expect(check({ funding: "Department funds", kind: "Our voucher" })).toMatchObject({
      errors: [],
      funding: "department",
      receiptKind: "voucher",
    });
    expect(check({ funding: "Staff's own money", kind: "Seller's receipt" })).toMatchObject({
      errors: [],
      funding: "personal",
      receiptKind: "seller",
    });
  });
  it("skips empty rows", () => {
    expect(
      checkRows(
        [{ row: 3, cells: { date: null, description: " " } }],
        choices,
        "2026-11-25",
        2_000_000,
      ),
    ).toEqual([]);
  });
});

describe("the template", () => {
  it("can be filled in and read back", async () => {
    const template = await buildTemplate(choices, "NGN");
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(template as never);
    const sheet = book.getWorksheet("Expenses")!;
    expect(sheet.getRow(1).values).toContain("Amount (NGN)");
    expect(sheet.getRow(1).values).not.toContain("Unit");
    sheet.getRow(2).values = [
      new Date(Date.UTC(2026, 10, 20)),
      "Rice",
      "Mama Nkechi",
      null,
      1500,
      "Unit funds",
      "Yes",
    ];
    sheet.getRow(4).values = [
      null,
      "Beans",
      "Iya Basira",
      null,
      { formula: "1000+500", result: 1500 },
      "Staff's own money",
      "No",
      "Market",
    ];
    const filled = new Uint8Array(await book.xlsx.writeBuffer());
    const read = await readSheet(filled);
    expect(read.ok && read.rows.map((r) => [r.row, r.cells.description, r.cells.amount])).toEqual([
      [2, "Rice", 1500],
      [4, "Beans", 1500],
    ]);
  });
  it("still reads sheets with the old Department heading", async () => {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet("Expenses");
    sheet.getRow(1).values = ["Date", "What it was for", "Amount (NGN)", "Department"];
    sheet.getRow(2).values = [new Date(Date.UTC(2026, 10, 20)), "Rice", 1500, "Kitchen"];
    const read = await readSheet(new Uint8Array(await book.xlsx.writeBuffer()));
    expect(read.ok && read.rows[0].cells.department).toBe("Kitchen");
  });
  it("refuses files that aren't spreadsheets", async () => {
    expect(unpackedSize(new TextEncoder().encode("hello"))).toBeNull();
    expect(await readSheet(new TextEncoder().encode("hello"))).toMatchObject({ ok: false });
  });
});
