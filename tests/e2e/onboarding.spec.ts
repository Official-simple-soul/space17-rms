import { createHmac } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const admin = createClient(url, process.env.SUPABASE_SECRET_KEY!, {
  auth: { persistSession: false },
});
const id = Date.now().toString(36);
const password = "Correct-horse-9!";
const rootEmail = `root-${id}@test.local`;
const ownerEmail = `owner-${id}@test.local`;

function totp(secret: string) {
  const bits = [...secret]
    .map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0"))
    .join("");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const hash = createHmac("sha1", key).update(counter).digest();
  const offset = hash[19] & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

async function signIn(page: Page, email: string) {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

async function enrol(page: Page) {
  await page.getByRole("button", { name: "Set up two-step verification" }).click();
  const secret = (await page.locator("code").textContent())!.trim();
  await page.getByLabel("6-digit code").fill(totp(secret));
  // The code sends itself once all six digits are in.
  return secret;
}

test.beforeAll(async () => {
  const { data, error } = await admin.auth.admin.createUser({
    email: rootEmail,
    password,
    email_confirm: true,
  });
  if (error) throw error;
  const granted = await admin.rpc("grant_platform_admin", { p_user: data.user.id });
  if (granted.error) throw granted.error;
});

test("public sign-up is blocked", async () => {
  const anon = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false },
  });
  const { error } = await anon.auth.signUp({ email: `x-${id}@test.local`, password });
  expect(error?.code).toBe("signup_disabled");
});

test("signed-out visitors are sent to sign in", async ({ page }) => {
  await page.goto("/platform");
  await expect(page).toHaveURL(/sign-in\?next=%2Fplatform/);
});

test("the privacy notice is open to everyone and linked from sign-in", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByRole("link", { name: "Privacy notice" }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.getByRole("heading", { name: "Privacy notice" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your rights" })).toBeVisible();
});

test("superadmin invites an organisation and its admin sets it up", async ({ page, browser }) => {
  await signIn(page, rootEmail);
  await expect(page).toHaveURL(/mfa/);
  await enrol(page);
  await expect(page).toHaveURL(/platform/);
  await page.getByRole("button", { name: "Invite organisation" }).click();
  await page.getByLabel("Organisation admin's email").fill(ownerEmail);
  await page.getByRole("button", { name: "Create invitation" }).click();
  const link = (await page.getByTestId("invite-link").textContent())!;

  const owner = await (await browser.newContext()).newPage();
  await owner.goto(link);
  await expect(owner.getByRole("listitem").filter({ hasText: "current step" })).toContainText(
    "Your account",
  );
  await owner.screenshot({ animations: "disabled", path: "test-results/invite-step-1.png" });
  await owner.getByLabel("Full name").fill("Ada Owner");
  await owner.getByLabel("Password", { exact: true }).fill(password);
  await owner.getByRole("button", { name: "Create account" }).click();
  await expect(owner.getByRole("listitem").filter({ hasText: "current step" })).toContainText(
    "Your organisation",
  );
  await owner.screenshot({ animations: "disabled", path: "test-results/invite-step-2.png" });
  await owner.getByLabel("Organisation name").fill(`Acme ${id}`);
  await owner.getByRole("button", { name: "Create organisation" }).click();
  // A new admin sets up two-step verification before anything else.
  await expect(owner).toHaveURL(/\/mfa/);
  await expect(owner.getByText("Your role needs an extra layer of security.")).toBeVisible();
  const secret = await enrol(owner);
  await expect(owner.getByRole("heading", { name: "Hello, Ada" })).toBeVisible();
  const slug = `acme-${id}`;
  await expect(owner).toHaveURL(new RegExp(`/o/${slug}$`));
  await owner.screenshot({
    animations: "disabled",
    path: "test-results/dashboard.png",
    fullPage: true,
  });

  await owner.goto("/account");
  await expect(owner.getByText("Two-step verification is on.").first()).toBeVisible();
  await owner.goto(`/o/${slug}/settings`);
  await owner.getByLabel("Organisation name").fill(`Acme Group ${id}`);
  await owner.getByRole("button", { name: "Save changes" }).click();
  await expect(owner.getByText("Organisation details saved.").first()).toBeVisible();
  await expect(owner.getByText(new RegExp(`/o/${slug}$`))).toBeVisible();
  // The menu names the organisation, with its logo once one is uploaded.
  const brand = owner.getByRole("complementary").getByTestId("org-name");
  await expect(brand).toHaveText(`Acme Group ${id}`);
  await owner.getByLabel("Logo image").setInputFiles({
    name: "logo.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
      "base64",
    ),
  });
  await expect(owner.getByText("Logo saved.").first()).toBeVisible();
  const logo = owner.getByRole("complementary").locator(`img[src^="/o/${slug}/logo"]`);
  await expect(logo).toBeVisible();
  await expect
    .poll(() => logo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
    .toBe(256);
  await expect(owner.getByText("Powered by")).toBeVisible();
  await owner.screenshot({ animations: "disabled", path: "test-results/settings-logo.png" });
  // Dark mode: one tap in the menu, kept after reloading, and changed back from Account.
  const html = owner.locator("html");
  await owner
    .getByRole("complementary")
    .getByRole("button", { name: "Switch to dark mode" })
    .click();
  await expect(html).toHaveClass(/\bdark\b/);
  await owner.reload();
  await expect(html).toHaveClass(/\bdark\b/);
  await expect(owner.getByRole("heading", { name: "Settings" })).toBeVisible();
  await owner.screenshot({ animations: "disabled", path: "test-results/settings-dark.png" });
  await owner.goto("/account");
  await owner.getByRole("radio", { name: "Light" }).click();
  await expect(html).not.toHaveClass(/\bdark\b/);
  await owner.getByRole("radio", { name: "Match my device" }).click();
  await expect(owner.getByRole("radio", { name: "Match my device" })).toBeChecked();
  await owner.goto(`/o/${slug}/settings`);
  await owner.getByRole("link", { name: "Receipts", exact: true }).click();
  await expect(owner).toHaveURL(/settings\?tab=receipts/);
  const rule = owner.getByLabel("A receipt is required from (₦)");
  await expect(rule).toHaveValue("20,000");
  await rule.fill("15,000");
  await owner.getByRole("button", { name: "Save receipt rule" }).click();
  await expect(owner.getByText("Receipt rule saved.").first()).toBeVisible();
  await owner.reload();
  await expect(owner.getByLabel("A receipt is required from (₦)")).toHaveValue("15,000");
  await expect(owner.getByRole("heading", { name: "Settings" })).toBeVisible();
  await owner.screenshot({ animations: "disabled", path: "test-results/settings-receipts.png" });
  await owner.goto(`/o/${slug}/audit`);
  await expect(owner.getByRole("row", { name: /Organisation updated/ }).first()).toBeVisible();
  await owner.goto(`/o/${slug}/members`);
  await expect(owner.getByRole("row", { name: /Ada Owner.*Organisation admin/ })).toBeVisible();

  // Reused link, foreign pages and the MFA challenge on the next sign-in.
  const stranger = await (await browser.newContext()).newPage();
  await stranger.goto(link);
  await expect(stranger.getByText("already been used").first()).toBeVisible();
  expect((await owner.goto("/platform"))?.status()).toBe(404);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/platform");
  await page.getByRole("button", { name: `Copy link to Acme Group ${id}` }).click();
  await expect(page.getByText("Link copied.").first()).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(
    new RegExp(`/o/${slug}$`),
  );
  await page.goto(`/o/${slug}`);
  await expect(page.getByText("We couldn't find that page").first()).toBeVisible();

  await signIn(stranger, ownerEmail);
  await expect(stranger).toHaveURL(/mfa/);
  await stranger.goto(`/o/${slug}`);
  await expect(stranger).toHaveURL(/mfa/);
  await stranger.getByLabel("6-digit code").fill("000000");
  await expect(
    stranger.locator("#content, main").getByText("That code didn't work").first(),
  ).toBeVisible();
  await expect(stranger).toHaveURL(/mfa/);
  await stranger.screenshot({ animations: "disabled", path: "test-results/mfa-wrong.png" });
  await stranger.getByLabel("6-digit code").fill(totp(secret));
  await expect(stranger).toHaveURL(new RegExp(`/o/${slug}$`));
  await expect(stranger.getByLabel("Switch organisation")).toHaveCount(0);

  // Recovery codes: reminded on the dashboard, shown once, and one gets back in without the phone.
  await stranger.getByRole("link", { name: "Create them" }).click();
  await stranger.getByRole("button", { name: "Create recovery codes" }).click();
  const codes = stranger.getByRole("list", { name: "Recovery codes" }).getByRole("listitem");
  await expect(codes).toHaveCount(10);
  const code = (await codes.first().textContent())!.trim();
  await stranger.screenshot({ animations: "disabled", path: "test-results/recovery-codes.png" });
  const lost = await (await browser.newContext()).newPage();
  await signIn(lost, ownerEmail);
  await expect(lost).toHaveURL(/mfa/);
  await lost.getByRole("button", { name: "Lost your phone? Use a recovery code" }).click();
  await lost.getByLabel("Recovery code").fill("AAAAA-22222");
  await lost.getByRole("button", { name: "Use recovery code" }).click();
  await expect(lost.getByText("That code didn't work, or it was already used.")).toBeVisible();
  await lost.getByLabel("Recovery code").fill(code.toLowerCase());
  await lost.getByRole("button", { name: "Use recovery code" }).click();
  await expect(lost.getByText("Recovery code accepted").first()).toBeVisible();
  await expect(lost.getByRole("button", { name: "Set up two-step verification" })).toBeVisible();
  await enrol(lost);
  await expect(lost).toHaveURL(new RegExp(`/o/${slug}$`));
  await expect(lost.getByText("Save recovery codes")).toBeVisible();
  await stranger.reload();
  await expect(stranger).toHaveURL(/sign-in/);

  await page.goto("/platform");
  await page.getByRole("button", { name: `Manage Acme Group ${id}` }).click();
  await page.getByLabel("Reason").fill("Testing suspension");
  await page.getByRole("button", { name: "Suspend" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Suspend" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("row", { name: new RegExp(`Acme Group ${id}`) })).toContainText(
    /suspended/i,
  );
  await page.screenshot({
    animations: "disabled",
    path: "test-results/platform.png",
    fullPage: true,
  });
  await lost.goto(`/o/${slug}`);
  await expect(lost.getByRole("heading", { name: /is suspended/ })).toBeVisible();
});

test("password reset changes the password", async ({ page, request }) => {
  const email = `reset-${id}@test.local`;
  await admin.auth.admin.createUser({ email, password, email_confirm: true });
  await page.goto("/forgot-password");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByText("a reset link is on its way").first()).toBeVisible();
  let body = "";
  await expect
    .poll(async () => {
      const list = await (
        await request.get(
          `${process.env.MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`,
        )
      ).json();
      if (!list.messages?.length) return false;
      body = (
        await (
          await request.get(`${process.env.MAILPIT_URL}/api/v1/message/${list.messages[0].ID}`)
        ).json()
      ).Text;
      return true;
    })
    .toBe(true);
  await page.goto(body.match(/https?:\/\/[^\s)]+/)![0]);
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
  await page.getByLabel("New password").fill("Another-horse-10!");
  await page.getByLabel("Confirm password").fill("Another-horse-10!");
  await page.getByRole("button", { name: "Save password" }).click();
  await expect(page).toHaveURL(/no-organisation/);
});

test("access request and mobile layout", async ({ page }) => {
  await page.goto("/sign-in");
  await page.screenshot({ animations: "disabled", path: "test-results/sign-in.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/request-access");
  await page.screenshot({ animations: "disabled", path: "test-results/mobile.png" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByLabel("Organisation name").fill("Test Org");
  await page.getByLabel("Your name").fill("Test Person");
  await page.getByLabel("Work email").fill(`ask-${id}@test.local`);
  await page.getByRole("button", { name: "Request access" }).click();
  await expect(page.getByText("Thanks.").first()).toBeVisible();
});

test("sign out asks for confirmation", async ({ page }) => {
  const email = `out-${id}@test.local`;
  await admin.auth.admin.createUser({ email, password, email_confirm: true });
  await signIn(page, email);
  await expect(page).toHaveURL(/no-organisation/);
  await page.getByRole("button", { name: "Sign out" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await page.screenshot({ animations: "disabled", path: "test-results/sign-out.png" });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page).toHaveURL(/no-organisation/);
  await page.goto("/mfa");
  await page.screenshot({ animations: "disabled", path: "test-results/mfa.png" });
  await page.getByRole("button", { name: "Sign out" }).click();
  await dialog.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/sign-in/);
  await page.goto("/account");
  await expect(page).toHaveURL(/sign-in/);
});

test("someone in two organisations can switch and returns to the last one", async ({ page }) => {
  const email = `two-${id}@test.local`;
  const { data } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  const user = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false },
  });
  await user.auth.signInWithPassword({ email, password });
  const root = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false },
  });
  const rootUser = `inviter-${id}@test.local`;
  const made = await admin.auth.admin.createUser({
    email: rootUser,
    password,
    email_confirm: true,
  });
  await admin.rpc("grant_platform_admin", { p_user: made.data.user!.id });
  await root.auth.signInWithPassword({ email: rootUser, password });
  const factor = await root.auth.mfa.enroll({ factorType: "totp" });
  if (factor.error) throw factor.error;
  await root.auth.mfa.challengeAndVerify({
    factorId: factor.data.id,
    code: totp(factor.data.totp.secret),
  });
  for (const name of ["alpha", "beta"]) {
    const invite = await root.rpc("create_org_invite", { p_email: email });
    const accepted = await user.rpc("accept_org_invite", {
      p_token: invite.data,
      p_name: `${name} ${id}`,
      p_slug: `${name}-${id}`,
    });
    if (accepted.error) throw accepted.error;
  }
  expect(data.user).toBeTruthy();
  await signIn(page, email);
  // They run both organisations, so two-step verification comes first.
  await expect(page).toHaveURL(/\/mfa/);
  await enrol(page);
  await expect(page).toHaveURL(new RegExp(`/o/alpha-${id}$`));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: `alpha ${id}. Switch organisation` }).click();
  await page.getByRole("link", { name: `beta ${id}` }).click();
  await expect(page).toHaveURL(new RegExp(`/o/beta-${id}$`));
  await expect(page.getByRole("banner").getByTestId("org-name")).toHaveText(`beta ${id}`);
  await page.screenshot({ animations: "disabled", path: "test-results/mobile-org.png" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.goto("/");
  await expect(page).toHaveURL(new RegExp(`/o/beta-${id}$`));
});

test("password can be shown and hidden", async ({ page }) => {
  await page.goto("/sign-in");
  const field = page.getByLabel("Password", { exact: true });
  await field.fill("secret-words");
  await expect(field).toHaveAttribute("type", "password");
  await page.getByLabel("Email").focus();
  await page.getByRole("button", { name: "Show password" }).click();
  await expect(field).toHaveAttribute("type", "text");
  await expect(field).toHaveValue("secret-words");
  await page.waitForTimeout(400);
  await page.locator("form").screenshot({ path: "test-results/password-shown.png" });
  await page.getByRole("button", { name: "Hide password" }).click();
  await expect(field).toHaveAttribute("type", "password");
  await page.locator("form").screenshot({ path: "test-results/password-hidden.png" });
});
