import ExcelJS from "exceljs";
import { describe, expect, it, vi } from "vitest";
import { checkDraft } from "@/features/requests/form";
import { checkRows, readProvision } from "@/features/requests/import";
import type { RequestOptions } from "@/features/requests/schema";
import { notificationMessage, notificationPath } from "@/features/notifications/message";

vi.mock("server-only", () => ({}));
const { buildTemplate, readSheet } = await import("@/features/requests/sheet");

const options: RequestOptions = {
  departments: [
    { id: "fld", name: "Field", approvers: ["Ada"] },
    { id: "emp", name: "Empty", approvers: [] },
  ],
  categories: [{ id: "sup", name: "Supplies" }],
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
      category: "Food",
      provision: "Swap it",
      quantity: "lots",
      neededBy: "01/01/2020",
    });
    expect(row.errors).toEqual([
      "Say what you need.",
      '"Kitchen" isn\'t one of your departments.',
      '"Food" isn\'t a category.',
      "Choose Give me the money or Provide it for me under How.",
      "Write the quantity as a number, such as 2.",
      "The needed-by date has passed.",
    ]);
  });

  it("refuses departments nobody can approve for", () => {
    expect(check({ department: "Empty" }).errors[0]).toMatch(/No one can approve/);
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
    expect(sheet.getRow(1).getCell(7).value).toBe("Unit cost (NGN)");
    sheet.getRow(2).values = ["Chairs", "Hall", "Field", "", "Give me the money", 10, 5000];
    const filled = new Uint8Array(await book.xlsx.writeBuffer());
    const read = await readSheet(filled);
    expect(read).toMatchObject({
      ok: true,
      rows: [{ row: 2, cells: { title: "Chairs", price: 5000 } }],
    });
  });

  it("refuses a sheet without the headings", async () => {
    const book = new ExcelJS.Workbook();
    book.addWorksheet("Requests").getRow(1).values = ["Name"];
    const read = await readSheet(new Uint8Array(await book.xlsx.writeBuffer()));
    expect(read).toMatchObject({ ok: false });
  });
});

describe("provided items", () => {
  const item = { key: "a", description: "Projector", quantity: "1", price: "" };
  const draft = { title: "Projector", purpose: "Talks", departmentId: "fld", itemised: true };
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
