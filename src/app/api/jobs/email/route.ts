import { createHash, timingSafeEqual } from "node:crypto";
import { deliverEmails, queueReminders } from "@/features/notifications/deliver";
import { deliverPushes } from "@/features/notifications/push";

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Called every few minutes by the host's scheduler with the CRON_SECRET. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const given = request.headers.get("authorization") ?? "";
  if (!secret || !timingSafeEqual(digest(given), digest(`Bearer ${secret}`)))
    return new Response("Not found", { status: 404 });
  // Reminders must never stop other email from going out.
  await queueReminders().catch((error: unknown) =>
    console.error("Reminders failed", error instanceof Error ? error.message : "unknown"),
  );
  const fail = (what: string) => (error: unknown) => {
    console.error(`${what} failed`, error instanceof Error ? error.message : "unknown");
    return { sent: 0, failed: 0, error: true };
  };
  // Push and email are independent: one failing never holds up the other.
  const [email, push] = await Promise.all([
    deliverEmails(),
    deliverPushes().catch(fail("Push delivery")),
  ]);
  return Response.json({ ...email, push });
}
