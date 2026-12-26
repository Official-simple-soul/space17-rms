import ExcelJS from "exceljs";
import { expect, test } from "@playwright/test";
import { admin, confirm, createOrganisation, password, signIn } from "./helpers";

test("requests sent from Excel, changed with a reason, then refunded", async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  const id = `c${Date.now().toString(36)}`;
  const base = await createOrganisation(id, `boss-${id}@test.local`);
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

  // Staff send a small budget from Excel.
  await signIn(page, staffEmail);
  await expect(page).toHaveURL(new RegExp(`${base}$`));
  await page.goto(`${base}/requests`);
  await page.getByRole("link", { name: "Add bulk requests" }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download template" }).click();
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(await (await download).path());
  const sheet = book.getWorksheet("Requests")!;
  sheet.getRow(2).values = ["Venue", "End of year party", "Give me the money", 1, 50000];
  sheet.getRow(3).values = ["Projector", "For the talks", "Provide it for me", 1, null];
  sheet.getRow(4).values = ["Chairs", "For the hall", "Give me the money", 20, null];
  await page.locator("#import-file").setInputFiles({
    name: "budget.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(await book.xlsx.writeBuffer()),
  });
  await expect(
    page.getByRole("status").filter({ hasText: "2 requests ready, ₦50,000.00 in all, 1 row" }),
  ).toBeVisible();
  await expect(page.getByText("Add the unit cost.")).toBeVisible();
  await page.screenshot({ animations: "disabled", path: "test-results/request-import.png" });
  // Nothing is sent until they say whether it's all one job.
  await expect(page.getByRole("button", { name: "Send 2 requests" })).toBeDisabled();
  await page.getByRole("button", { name: "No, send them one by one" }).click();
  await page.getByRole("button", { name: "Send 2 requests" }).click();
  await confirm(page);
  await expect(page).toHaveURL(new RegExp(`${base}/requests$`));
  await expect(page.getByRole("link", { name: /Projector/ }).first()).toBeVisible();

  // Several things for one job go as one request, with each row as an item.
  await page.getByRole("link", { name: "Add bulk requests" }).click();
  sheet.getRow(2).values = ["Tap 1/2 inch", "Leaks", "Give me the money", 3, 1000];
  sheet.getRow(3).values = ["Flush handle", "Leaks", "Give me the money", 6, 3500];
  sheet.getRow(4).values = ["Logistics", "Moving the items", "Give me the money", 1, 6000];
  await page.locator("#import-file").setInputFiles({
    name: "taps.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(await book.xlsx.writeBuffer()),
  });
  await page.getByRole("button", { name: "Yes, send as one request" }).click();
  await expect(
    page.getByRole("button", { name: "Send as one request", exact: true }),
  ).toBeDisabled();
  await page.getByLabel("What is the job?").fill("Fix the hostel taps");
  await page.getByLabel("Why is it needed?").fill("Water is leaking in the rooms");
  await expect(
    page.getByRole("status").filter({ hasText: "One request with 3 items, ₦30,000.00 in all" }),
  ).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: "3 items ready, ₦30,000.00 in all" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Send as one request", exact: true }).click();
  await confirm(page);
  await expect(page).toHaveURL(new RegExp(`${base}/requests$`));
  await page
    .getByRole("link", { name: /Fix the hostel taps/ })
    .first()
    .click();
  await expect(page.getByText("Flush handle").first()).toBeVisible();
  await expect(page.getByText("Logistics").first()).toBeVisible();
  await expect(page.getByText("₦30,000.00").first()).toBeVisible();
  await page.goto(`${base}/requests`);

  // A pending request is changed, with the reason in the conversation.
  await page.getByRole("link", { name: /Venue/ }).first().click();
  await expect(page).toHaveURL(/requests\/[0-9a-f-]{36}$/);
  const detail = page.url();
  await page.getByRole("button", { name: "Edit request" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Continue to edit" }).click();
  await expect(page.getByText("Give a reason of at least 5 characters.").first()).toBeVisible();
  await page.getByLabel("What are you changing, and why?").fill("The venue now costs 60,000");
  await page.getByRole("dialog").getByRole("button", { name: "Continue to edit" }).click();
  await expect(page).toHaveURL(/\/edit$/);
  await page.getByLabel("How much do you need?").fill("60,000");
  await page.getByRole("button", { name: "Send request" }).click();
  await expect(page).toHaveURL(detail);
  await expect(page.getByText("Pending approval").first()).toBeVisible();
  await expect(page.locator("#conversation").getByText("The venue now costs 60,000")).toBeVisible();
  await expect(page.getByText("took it back to make changes").first()).toBeVisible();

  // Approved, funds released by finance, and disbursed by the approver.
  const approver = await (await browser.newContext()).newPage();
  await signIn(approver, approverEmail);
  await approver.goto(detail);
  await approver.getByRole("button", { name: "Approve", exact: true }).click();
  await approver.getByRole("dialog").getByRole("button", { name: "Approve" }).click();
  await expect(approver.getByRole("heading", { name: "Funds" })).toBeVisible();
  const payer = await (await browser.newContext()).newPage();
  await signIn(payer, financeEmail);
  await payer.goto(detail);
  await payer.getByRole("button", { name: "Release funds" }).click();
  await payer.getByRole("dialog").getByRole("button", { name: "Release funds" }).click();
  await confirm(payer);
  await expect(payer.getByText("Funds released", { exact: true }).first()).toBeVisible();
  await approver.reload();
  await approver.getByRole("button", { name: "Mark as disbursed" }).click();
  await confirm(approver);
  await expect(approver.getByText("Disbursed", { exact: true }).first()).toBeVisible();

  // The fee changed and the approver doesn't agree: the money goes back.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Did the cost change?" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Withdraw" })).toHaveCount(0);
  await page.getByRole("button", { name: "Give the money back" }).click();
  await page.getByLabel("Why are you giving it back?").fill("The fee went up and it wasn't agreed");
  await page.getByRole("dialog").getByRole("button", { name: "Ask for refund" }).click();
  await expect(page.getByText("Refund asked for").first()).toBeVisible();

  await approver.reload();
  await approver.getByRole("button", { name: "Approve refund" }).click();
  await confirm(approver);
  await expect(approver.getByText("Refund approved").first()).toBeVisible();

  await page.reload();
  await page.getByLabel("Transfer reference (optional)").fill("TRF-881");
  await page.getByRole("button", { name: "Mark as sent" }).click();
  await expect(page.getByText("Refund sent").first()).toBeVisible();

  await payer.reload();
  await expect(payer.getByText(/reference TRF-881/).first()).toBeVisible();
  await payer.getByRole("button", { name: "Confirm it arrived" }).click();
  await confirm(payer);
  await expect(payer.getByText("Refunded", { exact: true }).first()).toBeVisible();

  await page.reload();
  const activity = page.getByRole("heading", { name: "Activity" }).locator("..");
  for (const step of [
    "asked to give the money back",
    "approved the refund",
    "sent the money back (₦60,000.00)",
    "confirmed the refund arrived",
  ])
    await expect(activity.getByText(step).first()).toBeVisible();
  await page.screenshot({
    animations: "disabled",
    path: "test-results/request-refunded.png",
    fullPage: true,
  });
});
