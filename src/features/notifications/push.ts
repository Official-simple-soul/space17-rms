import "server-only";
import { sendNotification, setVapidDetails, WebPushError, type PushSubscription } from "web-push";
import { PRIVACY_EMAIL } from "@/config/constants";
import { pushKeys } from "@/config/server-env";
import { createAdminClient } from "@/lib/supabase/admin";
import { notificationMessage, notificationPath } from "./message";
import { notificationPayload } from "./schema";

const BATCH = 50;
const MAX_BATCHES = 4;
/** Push services keep an undelivered message this long while a phone is off. */
const TTL_SECONDS = 24 * 60 * 60;

type Device = { endpoint: string; p256dh: string; auth: string };
export type PushMessage = { title: string; body: string; url: string; tag: string };

let configured = false;
/** Null while push is turned off (no keys). */
function sender() {
  const keys = pushKeys();
  if (!keys) return null;
  if (!configured) {
    setVapidDetails(`mailto:${PRIVACY_EMAIL}`, keys.publicKey, keys.privateKey);
    configured = true;
  }
  return sendNotification;
}

const asSubscription = (d: Device): PushSubscription => ({
  endpoint: d.endpoint,
  keys: { p256dh: d.p256dh, auth: d.auth },
});

/** 404 and 410 mean the device has gone: uninstalled, signed out or permission withdrawn. */
const isGone = (e: unknown) =>
  e instanceof WebPushError && (e.statusCode === 404 || e.statusCode === 410);

/** Sends one message to each device. Reports which were reached and which no longer exist. */
export async function pushTo(devices: Device[], message: PushMessage) {
  const push = sender();
  const result = {
    sent: [] as string[],
    gone: [] as string[],
    error: undefined as string | undefined,
  };
  if (!push) return result;
  const body = JSON.stringify(message);
  await Promise.all(
    devices.map(async (device) => {
      try {
        await push(asSubscription(device), body, {
          TTL: TTL_SECONDS,
          urgency: "high",
          topic: message.tag.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32),
        });
        result.sent.push(device.endpoint);
      } catch (e) {
        if (isGone(e)) result.gone.push(device.endpoint);
        else
          result.error =
            e instanceof WebPushError ? `${e.statusCode} ${e.body}`.slice(0, 300) : "Push failed";
      }
    }),
  );
  return result;
}

/** Sends what is due. Safe to run from several places at once: each message is claimed first. */
export async function deliverPushes() {
  const result = { sent: 0, failed: 0 };
  if (!sender()) return result;
  const admin = createAdminClient();
  for (let i = 0; i < MAX_BATCHES; i++) {
    const { data, error } = await admin.rpc("claim_pushes", { p_limit: BATCH });
    if (error) throw new Error("Could not read the push queue");
    await Promise.all(
      data.map(async (item) => {
        const devices = (item.devices ?? []) as Device[];
        const outcome = await pushTo(devices, {
          title: item.org_name,
          body: notificationMessage(item.type, notificationPayload(item.payload)),
          url: notificationPath(`/o/${item.org_slug}`, item.type, item),
          tag: item.id,
        });
        // Delivered somewhere, or nowhere left to deliver: done. Otherwise try again later.
        const ok = outcome.sent.length > 0 || outcome.gone.length === devices.length;
        if (ok) result.sent++;
        else result.failed++;
        await admin.rpc("finish_push", {
          p_id: item.id,
          p_attempt: item.attempt,
          p_ok: ok,
          p_error: ok ? undefined : outcome.error,
          p_sent: outcome.sent,
          p_gone: outcome.gone,
        });
      }),
    );
    if (data.length < BATCH) break;
  }
  return result;
}
