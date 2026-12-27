import { expect, test } from "@playwright/test";
import { admin, createOrganisation, newClient, password, signIn } from "./helpers";

test("an approver ticks several requests and approves them together", async ({ page }) => {
  const id = `m${Date.now().toString(36)}`;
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

  // Staff ask for three things.
  const staff = newClient();
  await staff.auth.signInWithPassword({ email: staffEmail, password });
  for (const [title, price] of [
    ["Fuel", 2_000_000],
    ["Printer ink", 1_500_000],
    ["Generator repair", 4_000_000],
  ] as const) {
    const saved = await staff.rpc("save_request", {
      p_org: org,
      p_id: null,
      p_department: dept,
      p_category: null as never,
      p_title: title,
      p_purpose: "For the unit",
      p_needed_by: null,
      p_supplier: "",
      p_items: [{ description: title, quantity: 1, unit_price_minor: price }],
      p_lock: null,
      p_provision: "money",
    });
    expect(saved.error).toBeNull();
    const request = saved.data as { id: string };
    expect((await staff.rpc("submit_request", { p_id: request.id, p_lock: 1 })).error).toBeNull();
  }

  // The approver ticks two and approves them at once.
  await signIn(page, approverEmail);
  await page.goto(`${base}/approvals`);
  await page.getByRole("checkbox", { name: /Fuel/ }).filter({ visible: true }).check();
  await page
    .getByRole("checkbox", { name: /Printer ink/ })
    .filter({ visible: true })
    .check();
  const chosen = page.getByRole("region", { name: "Chosen requests" });
  await expect(chosen).toContainText("2 chosen");
  await expect(chosen).toContainText("₦35,000.00");
  await page.screenshot({ animations: "disabled", path: "test-results/approve-many.png" });
  await chosen.getByRole("button", { name: "Approve (2)" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Comment (optional)").fill("Agreed in the meeting");
  await dialog.getByRole("button", { name: "Approve 2 requests" }).click();
  await expect(page.getByText("2 requests approved.").first()).toBeVisible();

  // Only the third is still waiting.
  await expect(chosen).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Generator repair" }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Fuel" })).toHaveCount(0);
  const fuel = (
    await admin.from("requests").select("status").eq("org_id", org).eq("title", "Fuel").single()
  ).data!.status;
  expect(fuel).toBe("approved");
});
