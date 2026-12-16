import ExcelJS from "exceljs";
import { expect, test } from "@playwright/test";
import { admin, confirm, createOrganisation, newClient, password, signIn } from "./helpers";

/** The first of next month, where the organisation is, and how the app names it. */
function nextMonth() {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
  const [y, m] = today.split("-").map(Number);
  const date = new Date(Date.UTC(y, m, 1));
  return {
    iso: date.toISOString().slice(0, 10),
    label: new Intl.DateTimeFormat("en-GB", {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(date),
  };
}

test("a month's budget is gathered, downloaded and marked as sent", async ({ page, browser }) => {
  test.setTimeout(300_000);
  const id = `b${Date.now().toString(36)}`;
  const month = nextMonth();
  const bossEmail = `boss-${id}@test.local`;
  const base = await createOrganisation(id, bossEmail);
  const org = (await admin.from("organisations").select("id").eq("slug", `acme-${id}`).single())
    .data!.id as string;
  const dept = (
    await admin
      .from("departments")
      .insert({ org_id: org, name: "Field", code: "FLD" })
      .select("id")
      .single()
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
      department_id: key === "approver" ? dept : null,
    });
    await admin
      .from("department_members")
      .insert({ org_id: org, department_id: dept, membership_id: member });
    return email;
  };
  const approverEmail = await add("Amaka", "approver");
  const staffEmail = await add("Tunde", "staff");
  const financeEmail = await add("Femi", "finance");

  const upload = async (rows: (string | number | null)[][]) => {
    await page.goto(`${base}/requests/import`);
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Download template" }).click();
    const book = new ExcelJS.Workbook();
    await book.xlsx.readFile(await (await download).path());
    const sheet = book.getWorksheet("Requests")!;
    rows.forEach((r, i) => (sheet.getRow(i + 2).values = r));
    await page.locator("#import-file").setInputFiles({
      name: "budget.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: Buffer.from(await book.xlsx.writeBuffer()),
    });
    await page.getByLabel("Budget month").selectOption(month.iso);
    await page.getByRole("button", { name: /^Send \d+ requests?$/ }).click();
    await expect(page.getByRole("alertdialog")).toContainText(`${month.label} budget`);
    await confirm(page);
    await expect(page).toHaveURL(new RegExp(`${base}/requests$`));
  };

  // A unit sends next month's items from Excel.
  await signIn(page, staffEmail);
  await upload([
    ["Fuel", "Field trips", null, "Give me the money", 4, 25000],
    ["Printer ink", "Reports", null, "Give me the money", 2, 15000],
  ]);
  await expect(page.getByRole("link", { name: "Budget", exact: true })).toHaveCount(0);

  // The approver agrees to the fuel.
  const approver = newClient();
  await approver.auth.signInWithPassword({ email: approverEmail, password });
  const fuel = (
    await admin.from("requests").select("id").eq("org_id", org).eq("title", "Fuel").single()
  ).data!.id as string;
  const detail = (await approver.rpc("get_request", { p_id: fuel })).data as {
    active_step: string;
    lock_version: number;
  };
  const decided = await approver.rpc("decide_request", {
    p_step: detail.active_step,
    p_lock: detail.lock_version,
    p_action: "approve",
    p_comment: "",
  });
  expect(decided.error).toBeNull();

  // Finance gathers the month.
  const financePage = await (await browser.newContext()).newPage();
  await signIn(financePage, financeEmail);
  await financePage.getByRole("link", { name: "Budget", exact: true }).click();
  await financePage.getByRole("link", { name: month.label }).click();
  await expect(financePage.getByTestId("budget-total")).toHaveText("₦130,000.00");
  await expect(financePage.getByText("₦30,000.00 still waiting for approval")).toBeVisible();

  const download = financePage.waitForEvent("download");
  await financePage.getByRole("link", { name: "Download Excel" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/budget-\d{4}-\d{2}\.xlsx$/);
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(await file.path());
  expect(book.getWorksheet("Summary")!.getCell("A2").value).toBe(`Budget for ${month.label}`);
  const items = book.getWorksheet("Items")!;
  expect(items.getColumn(3).values.slice(2, 4)).toEqual(["Fuel", "Printer ink"]);
  expect(items.getColumn(10).values.slice(2, 4)).toEqual(["Approved", "Waiting for approval"]);

  await financePage.getByRole("button", { name: "Mark as sent" }).click();
  const panel = financePage.getByRole("dialog");
  await expect(panel).toContainText("1 item is still waiting for approval");
  await panel.getByLabel("Note (optional)").fill("Emailed to the funder");
  await panel.getByRole("button", { name: "Mark as sent" }).click();
  await expect(financePage.getByTestId("budget-sent")).toContainText("2 items, ₦130,000.00");
  await expect(financePage.getByRole("link", { name: `${month.label} · Sent` })).toBeVisible();

  // Something asked for after the budget went out is marked.
  await upload([["Generator repair", "It broke", null, "Give me the money", 1, 40000]]);
  await page
    .getByRole("link", { name: /Generator repair/ })
    .first()
    .click();
  await expect(page.getByText("Added after the budget was sent")).toBeVisible();
  await financePage.reload();
  await expect(
    financePage
      .getByRole("listitem")
      .filter({ hasText: "Generator repair" })
      .getByText("Added after sending"),
  ).toBeVisible();
  await expect(financePage.getByTestId("budget-sent")).toContainText("1 item added since then");
  await financePage.screenshot({
    animations: "disabled",
    fullPage: true,
    path: "test-results/budget.png",
  });

  // The deadline is a setting.
  await signIn(page, bossEmail);
  await page.goto(`${base}/settings?tab=budgets`);
  await page.getByLabel("Units send next month's budget items by day").selectOption("15");
  await page.getByRole("button", { name: "Save budget settings" }).click();
  await expect(page.getByText("Budget settings saved.")).toBeVisible();
  await financePage.reload();
  await expect(financePage.getByText(/Units send their items by 15 /)).toBeVisible();
});
