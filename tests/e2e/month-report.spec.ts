import ExcelJS from "exceljs";
import { unzipSync } from "fflate";
import { expect, test } from "@playwright/test";
import { admin, createOrganisation, newClient, password, signIn } from "./helpers";

/** The first of last month, where the organisation is, and how the app names it. */
function lastMonth() {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
  const [y, m] = today.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 2, 1));
  return {
    iso: date.toISOString().slice(0, 10),
    label: new Intl.DateTimeFormat("en-GB", {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(date),
  };
}

test("a unit explains spending against its budget and finance downloads the month", async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  const id = `m${Date.now().toString(36)}`;
  const month = lastMonth();
  const base = await createOrganisation(id, `boss-${id}@test.local`);
  const org = (await admin.from("organisations").select("id").eq("slug", `acme-${id}`).single())
    .data!.id as string;
  const dept = (
    await admin
      .from("departments")
      .insert({ org_id: org, name: "Field", code: "FLD", created_at: "2020-01-01T00:00:00Z" })
      .select("id")
      .single()
  ).data!.id as string;
  const fuel = (
    await admin.from("categories").insert({ org_id: org, name: "Fuel" }).select("id").single()
  ).data!.id as string;
  const add = async (name: string, key: string) => {
    const email = `${name.toLowerCase()}-${id}@test.local`;
    const user = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: name },
    });
    const member = (
      await admin
        .from("memberships")
        .insert({ org_id: org, user_id: user.data.user!.id })
        .select("id")
        .single()
    ).data!.id as string;
    const role = (
      await admin.from("roles").select("id").eq("org_id", org).eq("system_key", key).single()
    ).data!.id as string;
    await admin.from("membership_roles").insert({
      org_id: org,
      membership_id: member,
      role_id: role,
      department_id: key === "hod" ? dept : null,
    });
    await admin
      .from("department_members")
      .insert({ org_id: org, department_id: dept, membership_id: member });
    const client = newClient();
    await client.auth.signInWithPassword({ email, password });
    return { email, client, member };
  };
  const head = await add("Amaka", "hod");
  const staff = await add("Tunde", "staff");
  const finance = await add("Femi", "finance");

  // Last month's budget: fuel at ₦40,000, approved and sent to the funder.
  const saved = await staff.client.rpc("save_request", {
    p_org: org,
    p_id: null,
    p_department: dept,
    p_category: fuel,
    p_title: "Fuel",
    p_purpose: "Field trips",
    p_needed_by: null,
    p_supplier: "",
    p_items: [{ description: "Fuel", quantity: 1, unit_price_minor: 4_000_000 }],
    p_lock: null,
    p_provision: "money",
  } as never);
  const request = (saved.data as { id: string }).id;
  await staff.client.rpc("submit_request", { p_id: request, p_lock: 1 });
  const step = (
    (await head.client.rpc("get_request", { p_id: request })).data as { active_step: string }
  ).active_step;
  expect(
    (
      await head.client.rpc("decide_request", {
        p_step: step,
        p_lock: 2,
        p_action: "approve",
        p_comment: "",
      })
    ).error,
  ).toBeNull();
  await admin.from("requests").update({ budget_month: month.iso }).eq("id", request);
  await admin.from("budget_sends").insert({
    org_id: org,
    month: month.iso,
    version: 1,
    sent_by: finance.member,
    total_minor: 4_000_000,
    items: [{ id: request }],
  });

  // ₦55,000 spent on fuel last month, accepted by the head.
  await admin
    .from("organisations")
    .update({ receipt_required_from_minor: 100_000_000 })
    .eq("id", org);
  const expense = await staff.client.rpc("save_expense", {
    p_org: org,
    p_id: null,
    p_category: fuel,
    p_department: dept,
    p_request: null,
    p_date: `${month.iso.slice(0, 8)}05`,
    p_description: "Diesel",
    p_seller: "Total Ikeja",
    p_location: null,
    p_phone: null,
    p_funding: "department",
    p_no_receipt: true,
    p_reason: "Pump printer was broken",
    p_items: [{ description: "Diesel", quantity: 1, unit_price_minor: 5_500_000 }],
    p_lock: null,
  } as never);
  expect(expense.error).toBeNull();
  const line = (expense.data as { id: string }).id;
  expect((await staff.client.rpc("submit_expense", { p_id: line, p_lock: 1 })).error).toBeNull();
  const read = await head.client.rpc("get_expense", { p_id: line });
  expect(read.error).toBeNull();
  const detail = read.data as { lock_version: number };
  expect(
    (
      await head.client.rpc("decide_expense", {
        p_id: line,
        p_lock: detail.lock_version,
        p_action: "accept",
        p_reason: null,
      } as never)
    ).error,
  ).toBeNull();

  const reportId = (
    (await head.client.rpc("get_expense", { p_id: line })).data as { report: { id: string } }
  ).report.id;

  // The head sees fuel 38% over and gives a reason.
  await signIn(page, head.email);
  await page.goto(`${base}/reports/${reportId}`);
  const comparison = page.locator("#budget");
  await expect(comparison).toContainText("Budget ₦40,000.00 · Spent ₦55,000.00");
  await expect(comparison).toContainText("+38%");
  await comparison.getByLabel("Why is Fuel over?").fill("Diesel price rose in the second week");
  await comparison.getByRole("button", { name: "Save reason" }).click();
  await expect(page.getByText("Reason saved.")).toBeVisible();
  await expect(comparison).toContainText("Diesel price rose in the second week");

  // Finance sees the month's money and downloads the report.
  const financePage = await (await browser.newContext()).newPage();
  await signIn(financePage, finance.email);
  await financePage.goto(`${base}/budget?month=${month.iso}`);
  const money = financePage.getByTestId("month-money");
  await expect(money.getByRole("row", { name: /Field/ })).toContainText("₦55,000.00");
  await expect(money.getByRole("row", { name: /Field/ })).toContainText("-₦55,000.00");
  await expect(financePage.getByText("1 unit's report isn't approved yet.")).toBeVisible();
  await financePage.screenshot({
    animations: "disabled",
    fullPage: true,
    path: "test-results/month-report.png",
  });

  const download = financePage.waitForEvent("download");
  await financePage.getByRole("link", { name: "Download report (zip)" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/report-\d{4}-\d{2}\.zip$/);
  const { readFile } = await import("node:fs/promises");
  const entries = unzipSync(new Uint8Array(await readFile((await file.path())!)));
  const name = Object.keys(entries).find((n) => n.endsWith(".xlsx"))!;
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(entries[name].buffer as ArrayBuffer);
  expect(book.getWorksheet("Summary")!.getCell("A2").value).toBe(
    `Monthly report for ${month.label}`,
  );
  const bva = book.getWorksheet("Budget vs Actual")!.getRow(2);
  expect(bva.getCell(2).value).toBe("Fuel");
  expect(bva.getCell(8).value).toBe("Diesel price rose in the second week");
  expect(book.getWorksheet("Expenses")!.getRow(2).getCell(10).value).toBe(
    "Pump printer was broken",
  );
});
