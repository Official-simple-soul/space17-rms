"use client";

import { useSyncExternalStore } from "react";
import { env } from "@/config/env";
import { removePushDevice, savePushDevice } from "@/features/notifications/push-actions";

/**
 * What this phone or computer can do: install the app, and receive notifications. One shared store,
 * read with useDevice(), so every card agrees and updates together.
 */

/** Chrome and Edge's install prompt. Not in the TypeScript DOM types yet. */
type InstallPrompt = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

export type Platform = "ios" | "android" | "mac-safari" | "desktop" | "other";
export type PushState =
  /** Push isn't set up on the server, or this browser can't do it. */
  | "unsupported"
  /** iPhone and iPad: only once the app is on the home screen. */
  | "needs-install"
  /** The person said no; only their browser or phone settings can undo it. */
  | "denied"
  | "off"
  | "on";

export type DeviceState = {
  ready: boolean;
  platform: Platform;
  installed: boolean;
  /** Chrome or Edge offered to install the app; installApp() shows their dialog. */
  canPrompt: boolean;
  /** The person said "Not now" to installing, recently. */
  installLater: boolean;
  push: PushState;
};

const SAVED = "rms-push-endpoint";
const LATER = "rms-install-later";
/** "Not now" hides the install card for this long. */
const LATER_DAYS = 30;
const INITIAL: DeviceState = {
  ready: false,
  platform: "other",
  installed: false,
  canPrompt: false,
  installLater: false,
  push: "unsupported",
};

let state = INITIAL;
let prompt: InstallPrompt | null = null;
let started = false;
const listeners = new Set<() => void>();

function set(next: Partial<DeviceState>) {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
}

function platform(): Platform {
  const ua = navigator.userAgent;
  // iPads report themselves as Macs, but have a touch screen.
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1))
    return "ios";
  if (/Android/.test(ua)) return "android";
  if (/Macintosh/.test(ua) && /Safari/.test(ua) && !/Chrome|Chromium|Edg|Firefox/.test(ua))
    return "mac-safari";
  if (/Windows|Macintosh|Linux|CrOS/.test(ua)) return "desktop";
  return "other";
}

/** A short name for the device, so people can tell their devices apart. */
function deviceLabel(): string {
  const ua = navigator.userAgent;
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "iPad";
  if (/iPhone/.test(ua)) return "iPhone";
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? "Android phone" : "Android tablet";
  if (/Windows/.test(ua)) return "Windows computer";
  if (/Macintosh/.test(ua)) return "Mac";
  if (/CrOS/.test(ua)) return "Chromebook";
  return "Computer";
}

const isInstalled = () =>
  window.matchMedia("(display-mode: standalone)").matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;

const canPush = () =>
  "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

async function registration() {
  if (!("serviceWorker" in navigator)) return null;
  return (await navigator.serviceWorker.getRegistration("/")) ?? null;
}

async function currentSubscription() {
  return (await (await registration())?.pushManager.getSubscription()) ?? null;
}

/** Tells the server about this device. Repeated once a day at most, which also heals any mix-up. */
async function remember(subscription: PushSubscription) {
  const json = subscription.toJSON();
  const mark = `${subscription.endpoint} ${new Date().toDateString()}`;
  if (localStorage.getItem(SAVED) === mark) return true;
  const result = await savePushDevice({
    endpoint: json.endpoint,
    keys: json.keys,
    label: deviceLabel(),
  });
  if (result.ok) localStorage.setItem(SAVED, mark);
  return result.ok;
}

async function pushState(): Promise<PushState> {
  if (!env.vapidPublicKey) return "unsupported";
  if (!canPush()) return platform() === "ios" && !isInstalled() ? "needs-install" : "unsupported";
  if (Notification.permission === "denied") return "denied";
  const subscription = await currentSubscription();
  if (!subscription || Notification.permission !== "granted") return "off";
  // Signed in as someone else, or the server forgot the device: tell it again.
  await remember(subscription).catch(() => {});
  return "on";
}

async function refresh() {
  set({
    installed: isInstalled(),
    canPrompt: prompt !== null,
    push: await pushState(),
    ready: true,
  });
}

/** Registers the service worker and starts listening. Safe to call more than once. */
export function startDevice() {
  if (started || typeof window === "undefined") return;
  started = true;
  const later = Number(localStorage.getItem(LATER) ?? 0);
  set({
    platform: platform(),
    installed: isInstalled(),
    installLater: Date.now() - later < LATER_DAYS * 24 * 60 * 60 * 1000,
  });
  window.addEventListener("beforeinstallprompt", (event) => {
    // Keep Chrome's own mini bar away; the app offers its own button instead.
    event.preventDefault();
    prompt = event as InstallPrompt;
    set({ canPrompt: true });
  });
  window.addEventListener("appinstalled", () => {
    prompt = null;
    set({ installed: true, canPrompt: false });
  });
  if ("serviceWorker" in navigator)
    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .catch(() => {})
      .finally(() => void refresh());
  else void refresh();
}

/** Hides the install card for a while. */
export function installLater() {
  localStorage.setItem(LATER, String(Date.now()));
  set({ installLater: true });
}

/** Shows Chrome or Edge's install dialog. */
export async function installApp() {
  if (!prompt) return false;
  await prompt.prompt();
  const { outcome } = await prompt.userChoice;
  prompt = null;
  set({ canPrompt: false, installed: outcome === "accepted" || state.installed });
  return outcome === "accepted";
}

function key(base64: string) {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4))
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

/** Asks permission (when needed), then turns notifications on for this device. */
export async function enablePush(): Promise<{ ok: boolean; message?: string }> {
  if (!env.vapidPublicKey || !canPush()) return { ok: false, message: "Not available here." };
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    await refresh();
    return {
      ok: false,
      message:
        permission === "denied"
          ? "Notifications are blocked. You can allow them in your settings."
          : "Notifications are still off.",
    };
  }
  const ready = await navigator.serviceWorker.ready;
  const subscription =
    (await ready.pushManager.getSubscription()) ??
    (await ready.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: key(env.vapidPublicKey),
    }));
  localStorage.removeItem(SAVED);
  const ok = await remember(subscription);
  await refresh();
  return ok ? { ok } : { ok, message: "We couldn't turn them on. Please try again." };
}

/** Turns notifications off for this device only. */
export async function disablePush() {
  const subscription = await currentSubscription();
  if (subscription) {
    await removePushDevice(subscription.endpoint).catch(() => {});
    await subscription.unsubscribe().catch(() => {});
  }
  localStorage.removeItem(SAVED);
  await refresh();
}

/** On sign out: the next person to use this device mustn't get this person's notifications. */
export async function forgetDevice() {
  try {
    await disablePush();
  } catch {
    // Signing out must never fail because of this.
  }
}

/** The endpoint for sending this device a test. */
export async function deviceEndpoint() {
  return (await currentSubscription())?.endpoint ?? null;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useDevice() {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => INITIAL,
  );
}
