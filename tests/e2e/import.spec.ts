import ExcelJS from "exceljs";
import { expect, test } from "@playwright/test";
import { admin, confirm, createOrganisation, password, signIn } from "./helpers";

test("staff add many expenses from a spreadsheet, add receipts and send them", async ({ page }) => {
  test.setTimeout(120_000);
  const id = `i${Date.now().toString(36)}`;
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
  const role = async (key: string) =>
    (await admin.from("roles").select("id").eq("org_id", org).eq("system_key", key).single()).data!
      .id as string;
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
    await admin.from("membership_roles").insert({
      org_id: org,
      membership_id: member,
      role_id: await role(key),
      department_id: department,
    });
    await admin
      .from("department_members")
      .insert({ org_id: org, department_id: dept, membership_id: member });
    return email;
  };
  const cook = await add("Bisi", "staff", null);
  await add("Halima", "hod", dept);

  await signIn(page, cook);
  await expect(page).toHaveURL(new RegExp(`${base}$`));
  await page.goto(`${base}/expenses`);
  await page.getByRole("link", { name: "Add bulk expenses" }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download template" }).click();
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(await (await download).path());
  const sheet = book.getWorksheet("Expenses")!;
  const today = new Date();
  const day = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
  sheet.getRow(2).values = [
    day,
    "Rice for lunch",
    "Mama Nkechi",
    null,
    15000,
    "Unit funds",
    "Yes",
    "Voucher",
  ];
  sheet.getRow(3).values = [
    day,
    "Pepper and onions",
    "Market stall",
    null,
    2500,
    "Staff's own money",
    "No",
    null,
    "The stall gives none",
  ];
  sheet.getRow(4).values = [
    day,
    "Palm oil",
    "Iya Basira",
    null,
    null,
    "Unit funds",
    "Yes",
    "Receipt",
  ];
  sheet.getRow(5).values = [
    day,
    "Tomatoes",
    "Iya Basira",
    null,
    3000,
    "Unit funds",
    "Yes",
    "Receipt",
  ];
  await page.locator("#import-file").setInputFiles({
    name: "kitchen.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(await book.xlsx.writeBuffer()),
  });
  await expect(
    page.getByRole("status").filter({ hasText: "3 expenses ready, 1 row with problems" }),
  ).toBeVisible();
  await expect(page.getByText("Add the amount.")).toBeVisible();
  await page.screenshot({
    animations: "disabled",
    path: "test-results/import-preview.png",
    fullPage: true,
  });

  await page.getByRole("button", { name: "Add 3 expenses" }).click();
  await expect(page).toHaveURL(/expenses\/import\/[0-9a-f-]+$/);
  await expect(page.getByText("2 expenses still need a receipt")).toBeVisible();
  await expect(page.getByText("Needs receipt", { exact: true })).toHaveCount(2);
  await page
    .locator('input[type="file"]:not([capture])')
    .first()
    .setInputFiles({
      name: "receipt.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4\nreceipt"),
    });
  // Nothing else was bought at that seller, so nothing is ticked; this receipt covers only the rice.
  const share = page.getByRole("dialog", { name: "Is anything else on this receipt?" });
  await expect(share.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await share.getByRole("button", { name: "Not now" }).click();
  await expect(share).toBeHidden();
  await expect(page.getByRole("button", { name: "Remove receipt.pdf" })).toBeVisible();
  await expect(page.getByText("Ready to send", { exact: true })).toHaveCount(2);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({
    animations: "disabled",
    path: "test-results/import-checklist.png",
    fullPage: true,
  });

  await page.getByRole("button", { name: "Send 2 to head" }).click();
  await confirm(page);
  await expect(page.getByText("2 expenses sent.").first()).toBeVisible();
  await expect(page.getByText("With head of unit")).toHaveCount(2);

  // One is left without a receipt: discard it, or finish and keep it as a draft.
  await expect(page.getByRole("link", { name: "Finish" })).toBeVisible();
  await page.getByRole("button", { name: "Discard 1" }).click();
  await confirm(page);
  await expect(page).toHaveURL(/\/expenses$/);
  await expect(page.getByText("1 draft discarded. 2 sent.").first()).toBeVisible();
});
