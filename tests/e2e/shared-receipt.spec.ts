import ExcelJS from "exceljs";
import { expect, test } from "@playwright/test";
import { admin, confirm, createOrganisation, password, signIn } from "./helpers";

test("items bought on one receipt become one expense, and can be taken back out", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const id = `s${Date.now().toString(36)}`;
  const base = await createOrganisation(id, `boss-${id}@test.local`);
  const org = (await admin.from("organisations").select("id").eq("slug", `acme-${id}`).single())
    .data!.id as string;
  const dept = (
    await admin
      .from("departments")
      .insert({ org_id: org, name: "Kitchen", code: "KIT" })
      .select("id")
      .single()
  ).data!.id as string;
  const add = async (name: string, key: string, department: string | null) => {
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
    await admin
      .from("membership_roles")
      .insert({ org_id: org, membership_id: member, role_id: role, department_id: department });
    await admin
      .from("department_members")
      .insert({ org_id: org, department_id: dept, membership_id: member });
    return email;
  };
  const cook = await add("Bisi", "staff", null);
  await add("Halima", "hod", dept);

  await signIn(page, cook);
  await expect(page).toHaveURL(new RegExp(`${base}$`));
  await page.goto(`${base}/expenses/import`);
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download template" }).click();
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(await (await download).path());
  const sheet = book.getWorksheet("Expenses")!;
  const today = new Date();
  const day = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
  const row = (n: number, what: string, seller: string, amount: number) =>
    (sheet.getRow(n).values = [day, what, seller, null, amount, "Unit funds", "Yes", "Receipt"]);
  row(2, "Rice 50kg", "Mama Ade Stores", 65000);
  row(3, "Beans", "Mama Ade Stores", 30000);
  row(4, "Palm oil", "mama ade  stores", 18000);
  row(5, "Transport to market", "Bolt", 24500);
  await page.locator("#import-file").setInputFiles({
    name: "kitchen.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(await book.xlsx.writeBuffer()),
  });
  await page.getByRole("button", { name: "Add 4 expenses" }).click();
  await expect(page).toHaveURL(/expenses\/import\/[0-9a-f-]+$/);
  await expect(page.getByText("Needs receipt", { exact: true })).toHaveCount(4);

  // One receipt on the rice; the other rows from the same seller and day are already ticked.
  await page
    .locator('input[type="file"]:not([capture])')
    .first()
    .setInputFiles({
      name: "receipt.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4\nreceipt"),
    });
  const share = page.getByRole("dialog", { name: "Is anything else on this receipt?" });
  await expect(share.getByRole("checkbox", { name: /Beans/ })).toBeChecked();
  await expect(share.getByRole("checkbox", { name: /Palm oil/ })).toBeChecked();
  await expect(share.getByRole("checkbox", { name: /Transport/ })).not.toBeChecked();
  await expect(share.getByText("3 items, ₦113,000")).toBeVisible();
  // Ticking a row from elsewhere warns that the receipt's details win.
  await share.getByRole("checkbox", { name: /Transport/ }).check();
  await expect(share.getByText("Different seller. It will take the receipt's.")).toBeVisible();
  await share.getByRole("checkbox", { name: /Transport/ }).uncheck();
  await page.screenshot({ animations: "disabled", path: "test-results/shared-receipt.png" });
  await share.getByRole("button", { name: "Use this receipt for 3 items" }).click();
  await expect(page.getByText("2 expenses added to this receipt.").first()).toBeVisible();
  await expect(share).toBeHidden();

  const joined = page.getByRole("link", { name: "Rice 50kg and 2 more" });
  await expect(joined).toBeVisible();
  await expect(page.getByText("₦113,000").first()).toBeVisible();
  await expect(page.getByText("Needs receipt", { exact: true })).toHaveCount(1);
  await expect(page.getByText("2 expenses, ₦137,500")).toBeVisible();

  // Taken out by mistake, then put back with "Same receipt as…".
  await page.getByRole("button", { name: "Take Palm oil out of this receipt" }).click();
  await expect(page.getByText("Taken out. It needs its own receipt now.").first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Rice 50kg and 1 more" })).toBeVisible();
  await expect(page.getByText("Needs receipt", { exact: true })).toHaveCount(2);
  const oil = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: "Palm oil" }) });
  await oil.getByRole("button", { name: "Same receipt as…" }).click();
  const pick = page.getByRole("dialog", { name: "Which receipt is it on?" });
  await expect(pick.getByRole("radio", { name: /Rice 50kg and 1 more/ })).toBeChecked();
  await pick.getByRole("button", { name: "Use this receipt" }).click();
  await expect(page.getByText("Added to that receipt.").first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Rice 50kg and 2 more" })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({
    animations: "disabled",
    path: "test-results/shared-receipt-list.png",
    fullPage: true,
  });

  await page.getByRole("button", { name: "Send 1 to head" }).click();
  await confirm(page);
  await expect(page.getByText("1 expense sent.").first()).toBeVisible();
  await joined.click();
  for (const item of ["Rice 50kg", "Beans", "Palm oil"])
    await expect(page.getByRole("cell", { name: new RegExp(`^${item} `) })).toBeVisible();
});
