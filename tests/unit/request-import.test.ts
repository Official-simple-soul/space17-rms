import ExcelJS from "exceljs";
import { describe, expect, it, vi } from "vitest";
import { checkDraft } from "@/features/requests/form";
import {
  checkBudgetRows,
  checkRows,
  readPriority,
  readProvision,
} from "@/features/requests/import";
import type { RequestOptions } from "@/features/requests/schema";
import { notificationMessage, notificationPath } from "@/features/notifications/message";

vi.mock("server-only", () => ({}));
const { buildBudgetTemplate, buildTemplate, readBudgetSheet, readSheet } =
  await import("@/features/requests/sheet");

const options: RequestOptions = {
  departments: [
    { id: "fld", name: "Field", approvers: ["Ada"], in_budget: true },
    { id: "emp", name: "Empty", approvers: [], in_budget: true },
  ],
  budget: { default_month: "2027-01-01", months: [{ month: "2027-01-01", sent: false }] },
};
const good = {
  title: "Chairs",
  purpose: "For the hall",
  department: "Field",
  provision: "Give me the money",
  quantity: 10,
  price: 5000,
};
const check = (cells: Record<string, unknown>, o = options) =>
  checkRows([{ row: 2, cells: { ...good, ...cells } as never }], o, "2026-12-14")[0];

describe("checking request rows", () => {
  it("accepts a complete row and works out the total", () => {
    const row = check({});
    expect(row.errors).toEqual([]);
    expect(row).toMatchObject({ provision: "money", quantity: 10, unitPriceMinor: 500_000 });
    expect(row.totalMinor).toBe(5_000_000);
  });

  it("fills in sensible defaults", () => {
    const row = check(
      { quantity: null, provision: null, department: null },
      {
        ...options,
        departments: [options.departments[0]],
      },
    );
    expect(row.errors).toEqual([]);
    expect(row).toMatchObject({ quantity: 1, provision: "money", department: { id: "fld" } });
  });

  it("lets a provided item leave the cost empty, but not money", () => {
    expect(check({ provision: "Provide it for me", price: null }).errors).toEqual([]);
    expect(check({ price: null }).errors).toContain("Add the unit cost.");
  });

  it("explains each problem", () => {
    const row = check({
      title: "",
      department: "Kitchen",
      provision: "Swap it",
      quantity: "lots",
      neededBy: "01/01/2020",
    });
    expect(row.errors).toEqual([
      "Say what you need.",
      '"Kitchen" isn\'t one of your departments.',
      "Choose Give me the money or Provide it for me under How.",
      "Write the quantity as a number, such as 2.",
      "The needed-by date has passed.",
    ]);
  });

  it("refuses departments nobody can approve for", () => {
    expect(check({ department: "Empty" }).errors[0]).toMatch(/No one can approve/);
  });

  it("treats a sheet without a priority as normal, and wants a reason for urgent", () => {
    expect(check({})).toMatchObject({ priority: "normal", priorityReason: "", errors: [] });
    expect(check({ priority: "Urgent" }).errors).toEqual(["Say why it's urgent."]);
    expect(check({ priority: "urgent", priorityReason: "Generator is down" })).toMatchObject({
      priority: "urgent",
      priorityReason: "Generator is down",
      errors: [],
    });
    // The first sheets offered "Can wait".
    expect(check({ priority: "Can wait", priorityReason: "Ignored" })).toMatchObject({
      priority: "normal",
      priorityReason: "",
      errors: [],
    });
    expect(check({ priority: "Now!" }).errors).toEqual(["Choose Urgent or Normal under Priority."]);
    // "Not urgent" must never be read as urgent.
    expect(readPriority("not urgent")).toBeNull();
  });

  it("reads How generously", () => {
    expect(readProvision("money")).toBe("money");
    expect(readProvision("")).toBe("money");
    expect(readProvision("provide it")).toBe("provide");
    expect(readProvision("maybe")).toBeNull();
  });
});

describe("the requests template", () => {
  it("reads back what was written in it", async () => {
    const template = await buildTemplate(options, "NGN");
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(template as never);
    const sheet = book.getWorksheet("Requests")!;
    expect(sheet.getRow(1).getCell(6).value).toBe("Unit cost (NGN)");
    expect(sheet.getRow(1).getCell(9).value).toBe("Priority (optional)");
    expect(sheet.getRow(1).getCell(10).value).toBe("Why it's urgent");
    sheet.getRow(2).values = ["Chairs", "Hall", "Field", "Give me the money", 10, 5000];
    sheet.getRow(2).getCell(9).value = "Normal";
    const filled = new Uint8Array(await book.xlsx.writeBuffer());
    const read = await readSheet(filled);
    expect(read).toMatchObject({
      ok: true,
      rows: [{ row: 2, cells: { title: "Chairs", price: 5000, priority: "Normal" } }],
    });
  });

  it("refuses a sheet without the headings", async () => {
    const book = new ExcelJS.Workbook();
    book.addWorksheet("Requests").getRow(1).values = ["Name"];
    const read = await readSheet(new Uint8Array(await book.xlsx.writeBuffer()));
    expect(read).toMatchObject({ ok: false });
  });
});

describe("the monthly budget upload", () => {
  const unit = options.departments[0];
  it("turns each row into a money item for the unit, totalled", () => {
    const [row, bare] = checkBudgetRows(
      [
        { row: 2, cells: { title: "Diesel", quantity: 20, price: 1200, remark: "Generator" } },
        { row: 3, cells: { title: "Toner", price: "35,000" } },
        { row: 4, cells: { remark: null } },
      ],
      unit,
    );
    expect(row).toMatchObject({
      title: "Diesel",
      purpose: "Generator",
      department: { id: "fld" },
      provision: "money",
      quantity: 20,
      totalMinor: 2_400_000,
      neededBy: "",
      supplier: "",
      errors: [],
    });
    expect(bare).toMatchObject({ purpose: "Budget item", quantity: 1, totalMinor: 3_500_000 });
  });

  it("explains each problem", () => {
    const [row] = checkBudgetRows(
      [{ row: 2, cells: { title: "x", quantity: "some", price: "free" } }],
      options.departments[1],
    );
    expect(row.errors).toEqual([
      "Say what the item is.",
      "No one can approve requests for Empty yet. Ask an admin.",
      "Write the quantity as a number, such as 2.",
      "Write the unit cost as a number, such as 1500.",
    ]);
    expect(checkBudgetRows([{ row: 2, cells: { title: "Pens" } }], unit)[0].errors).toEqual([
      "Add the unit cost.",
    ]);
  });

  it("has a template that totals each row and reads back what was written", async () => {
    const template = await buildBudgetTemplate("Field", "NGN");
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(template as never);
    const sheet = book.getWorksheet("Budget")!;
    expect(sheet.getRow(1).values).toEqual([
      ,
      "Item",
      "Quantity",
      "Unit cost (NGN)",
      "Total cost (NGN)",
      "Remark (optional)",
    ]);
    expect(sheet.getCell("D2").value).toMatchObject({ formula: 'IF(OR(B2="",C2=""),"",B2*C2)' });
    expect(sheet.getCell("D2").protection?.locked).not.toBe(false);
    expect(sheet.getCell("A2").protection).toMatchObject({ locked: false });
    sheet.getRow(2).getCell(1).value = "Diesel";
    sheet.getRow(2).getCell(2).value = 20;
    sheet.getRow(2).getCell(3).value = 1200;
    sheet.getRow(3).getCell(1).value = "Toner";
    sheet.getRow(3).getCell(3).value = 35000;
    sheet.getRow(3).getCell(5).value = "For the office printer";
    const read = await readBudgetSheet(new Uint8Array(await book.xlsx.writeBuffer()));
    if (!read.ok) throw new Error(read.message);
    const rows = checkBudgetRows(read.rows, unit);
    expect(rows.map((r) => [r.row, r.title, r.totalMinor, r.purpose, r.errors])).toEqual([
      [2, "Diesel", 2_400_000, "Budget item", []],
      [3, "Toner", 3_500_000, "For the office printer", []],
    ]);
  });
});

describe("provided items", () => {
  const item = { key: "a", description: "Projector", quantity: "1", price: "" };
  const draft = {
    title: "Projector",
    purpose: "Talks",
    departmentId: "fld",
    itemised: true,
    priority: "normal" as const,
    priorityReason: "",
  };
  it("may be sent without a price", () => {
    expect(checkDraft({ ...draft, provision: "provide", items: [item] })).toBeNull();
  });
  it("still need a price when asking for money", () => {
    expect(checkDraft({ ...draft, provision: "money", items: [item] })?.items.a).toMatch(/price/);
  });
});

describe("refund and change notices", () => {
  const p = { number: "REQ-7", title: "Venue", actor: "Ada", requester: "Bola" };
  it("say what to do next", () => {
    expect(notificationMessage("refund_approved", p)).toBe(
      "Ada approved giving back the money for REQ-7 Venue. Send it, then mark it as sent.",
    );
    expect(notificationMessage("request_changing", p)).toMatch(/took back REQ-7 Venue/);
    expect(
      notificationMessage("requests_imported", { requester: "Bola", title: "12 requests" }),
    ).toBe("Bola sent 12 requests for your approval");
    expect(
      notificationMessage("requests_imported", {
        requester: "Bola",
        title: "12 requests",
        urgent_count: 2,
      }),
    ).toBe("Bola sent 12 requests for your approval, 2 urgent");
  });
  it("say when a request is urgent, and when its priority changes", () => {
    expect(notificationMessage("approval_needed", { ...p, urgent: true })).toBe(
      "Urgent: Bola needs your approval: REQ-7 Venue",
    );
    expect(notificationMessage("request_priority", { ...p, priority: "normal" })).toBe(
      "Ada changed the priority of REQ-7 Venue to Normal",
    );
  });
  it("send approvers of an upload to the waiting list", () => {
    expect(
      notificationPath("/o/x", "requests_imported", {
        request_id: null,
        expense_id: null,
        report_id: null,
      }),
    ).toBe("/o/x/requests?tab=all&status=pending");
  });
});
