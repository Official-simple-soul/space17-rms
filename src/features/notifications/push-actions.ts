"use server";

import { z } from "zod";
import { getSession } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { pushTo } from "./push";

const endpoint = z.url().startsWith("https://").max(1000);
const device = z.object({
  endpoint,
  keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }),
  label: z.string().trim().max(60).optional(),
});
type Result = { ok: true } | { ok: false; message: string };
const FAILED: Result = { ok: false, message: "Something went wrong. Please try again." };

/** Remembers this phone or computer, so notifications reach it. */
export async function savePushDevice(input: unknown): Promise<Result> {
  const parsed = device.safeParse(input);
  if (!parsed.success) return FAILED;
  const { error } = await (
    await createClient()
  ).rpc("save_push_subscription", {
    p_endpoint: parsed.data.endpoint,
    p_p256dh: parsed.data.keys.p256dh,
    p_auth: parsed.data.keys.auth,
    p_label: parsed.data.label,
  });
  return error ? FAILED : { ok: true };
}

/** Stops notifications to this device, such as when turning them off or signing out. */
export async function removePushDevice(input: unknown): Promise<Result> {
  const parsed = endpoint.safeParse(input);
  if (!parsed.success) return FAILED;
  const { error } = await (
    await createClient()
  ).rpc("remove_push_subscription", { p_endpoint: parsed.data });
  return error ? FAILED : { ok: true };
}

/** Sends a test to this device only. */
export async function sendTestPush(input: unknown): Promise<Result> {
  const parsed = endpoint.safeParse(input);
  const session = await getSession();
  if (!parsed.success || !session) return FAILED;
  const { data } = await createAdminClient()
    .rpc("push_device", { p_user: session.userId, p_endpoint: parsed.data })
    .maybeSingle();
  if (!data) return { ok: false, message: "Turn notifications on for this device first." };
  const outcome = await pushTo([data], {
    title: "space17 RMS",
    body: "Notifications are working on this device.",
    url: "/account",
    tag: `test-${Date.now()}`,
  });
  if (outcome.sent.length) return { ok: true };
  if (outcome.gone.length) {
    await removePushDevice(parsed.data);
    return {
      ok: false,
      message: "This device stopped accepting notifications. Turn them on again.",
    };
  }
  return { ok: false, message: "We couldn't reach this device. Please try again." };
}
