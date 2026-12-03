import { expect, test } from "@playwright/test";
import { admin, createOrganisation, signIn } from "./helpers";

test("the app can be installed, with its own name and icon", async ({ request }) => {
  const manifest = await request.get("/manifest.webmanifest");
  expect(manifest.ok()).toBe(true);
  const app = await manifest.json();
  expect(app).toMatchObject({
    name: "space17 RMS",
    short_name: "space17 RMS",
    display: "standalone",
  });
  const purposes = app.icons.map((i: { purpose: string }) => i.purpose);
  expect(purposes).toEqual(expect.arrayContaining(["any", "maskable"]));
  for (const icon of [...app.icons.map((i: { src: string }) => i.src), "/apple-icon.png"])
    expect((await request.get(icon)).headers()["content-type"], icon).toBe("image/png");

  const worker = await request.get("/sw.js");
  expect(worker.ok()).toBe(true);
  expect(worker.headers()["cache-control"]).toContain("no-cache");
  expect((await request.get("/offline.html")).ok()).toBe(true);
});

test("an iPhone gets the app's name and icon, not the page title", async ({ page }) => {
  await page.goto("/sign-in");
  await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute(
    "content",
    "space17 RMS",
  );
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute("href", /apple-icon/);
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
    "href",
    "/manifest.webmanifest",
  );
});

test("shortcuts open the organisation last used, and offline shows a friendly page", async ({
  page,
  context,
}) => {
  const id = `w${Date.now().toString(36)}`;
  const owner = `boss-${id}@test.local`;
  const base = await createOrganisation(id, owner);
  await signIn(page, owner);
  await expect(page).toHaveURL(new RegExp(`${base}$`));

  await page.goto("/?go=new-request");
  await expect(page).toHaveURL(new RegExp(`${base}/requests/new$`));
  await page.goto("/?go=anything");
  await expect(page).toHaveURL(new RegExp(`${base}$`));

  // Notifications can be set for this device on the account page.
  await page.goto("/account");
  await expect(page.getByRole("heading", { name: "Notifications" })).toBeVisible();
  await expect(page.getByTestId("push-settings")).toContainText("Emails still arrive either way.");

  // The service worker takes over, then the connection drops.
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
    .toBe(true);
  await context.setOffline(true);
  await page.goto(base).catch(() => {});
  await expect(page.getByRole("heading", { name: "You're offline" })).toBeVisible();
  await page.screenshot({ animations: "disabled", path: "test-results/offline.png" });
  await context.setOffline(false);
  await expect(page).toHaveURL(new RegExp(`${base}$`));
  await expect(page.getByRole("heading", { name: "You're offline" })).toHaveCount(0);

  // Nothing about the organisation was stored for offline use.
  const cached = await page.evaluate(async () => {
    const names = await caches.keys();
    const entries = await Promise.all(
      names.map(async (n) =>
        (await (await caches.open(n)).keys()).map((r) => new URL(r.url).pathname),
      ),
    );
    return entries.flat();
  });
  expect(cached.sort()).toEqual(["/icons/icon-192.png", "/offline.html"]);
});

test("notifications can be turned on for a device, tested, and turned off", async ({
  page,
  context,
}) => {
  const id = `n${Date.now().toString(36)}`;
  const owner = `boss-${id}@test.local`;
  const base = await createOrganisation(id, owner);
  // Test browsers have no push service, so this stands in for the phone's side: permission and a
  // subscription. Everything after that (our server, database and sending) is real.
  await context.addInitScript(() => {
    // Kept in sessionStorage so it lasts across page loads, like a real phone's would.
    const on = (key: string) => sessionStorage.getItem(key) === "1";
    const endpoint = "https://push.invalid/rms-test-device";
    const fake = {
      endpoint,
      toJSON: () => ({ endpoint, keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) } }),
      unsubscribe: async () => (sessionStorage.removeItem("sub"), true),
    } as unknown as PushSubscription;
    Object.defineProperty(Notification, "permission", {
      get: () => (on("allowed") ? "granted" : "default"),
    });
    Notification.requestPermission = async () => (
      sessionStorage.setItem("allowed", "1"),
      "granted"
    );
    PushManager.prototype.getSubscription = async () => (on("sub") ? fake : null);
    PushManager.prototype.subscribe = async () => (sessionStorage.setItem("sub", "1"), fake);
  });
  await signIn(page, owner);
  await expect(page).toHaveURL(new RegExp(`${base}$`));
  await expect(page.getByTestId("push-card")).toBeVisible();
  await page.screenshot({ animations: "disabled", path: "test-results/app-cards.png" });
  await page.getByTestId("push-card").getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByText("Notifications are on for this device.").first()).toBeVisible();
  await expect(page.getByTestId("push-card")).toHaveCount(0);
  const user = (await admin.auth.admin.listUsers({ perPage: 1000 })).data.users.find(
    (u) => u.email === owner,
  )!;
  const saved = await admin.from("push_subscriptions").select("label").eq("user_id", user.id);
  expect(saved.data).toHaveLength(1);

  await page.goto("/account");
  const settings = page.getByTestId("push-settings");
  await expect(settings).toContainText("On for this device.");
  await settings.getByRole("button", { name: "Send a test" }).click();
  await expect(page.getByText(/Test sent|couldn't reach/).first()).toBeVisible();
  await settings.getByRole("button", { name: "Turn off" }).click();
  await expect(settings).toContainText("Off for this device.");
  expect(
    (await admin.from("push_subscriptions").select("id").eq("user_id", user.id)).data,
  ).toHaveLength(0);
});
