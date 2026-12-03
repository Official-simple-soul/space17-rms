"use client";

import { Bell, Download, Share, SquarePlus, X } from "lucide-react";
import Image from "next/image";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/surface";
import { enablePush, installApp, installLater, useDevice, type DeviceState } from "../device";

const where = (d: DeviceState) =>
  d.platform === "ios" || d.platform === "android" ? "home screen" : "dock or taskbar";
const thing = (d: DeviceState) =>
  d.platform === "ios" || d.platform === "android" ? "phone" : "computer";

/** Looks like the button or menu row Safari shows, so people know what to tap. */
function SafariChip({ children }: { children: React.ReactNode }) {
  return (
    <span className="bg-paper border-ink/10 mx-0.5 inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 align-middle text-[13px] font-medium whitespace-nowrap shadow-[0_1px_2px_rgb(10_10_10/0.08)]">
      {children}
    </span>
  );
}

function Step({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="bg-ink text-canvas mt-0.5 grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold tabular-nums">
        {n}
      </span>
      <p className="min-w-0 flex-1 text-sm leading-7">{children}</p>
    </li>
  );
}

/** The steps Apple requires: Safari has no install button for websites. */
function IosSteps({ push }: { push: boolean }) {
  return (
    <ol className="bg-ink/[0.035] space-y-3 rounded-2xl p-4">
      <Step n={1}>
        Tap the Share button{" "}
        <SafariChip>
          <Share className="size-4 text-[#0a84ff]" aria-hidden />
          <span className="sr-only">Share</span>
        </SafariChip>{" "}
        in Safari&apos;s toolbar
      </Step>
      <Step n={2}>
        Scroll down and tap{" "}
        <SafariChip>
          Add to Home Screen
          <SquarePlus className="size-4" aria-hidden />
        </SafariChip>
      </Step>
      <Step n={3}>
        Tap <strong className="font-semibold">Add</strong>
        {push ? ", then open it from your home screen to turn on notifications" : ""}
      </Step>
    </ol>
  );
}

function InstallCard({ device }: { device: DeviceState }) {
  const [busy, setBusy] = useState(false);
  return (
    <Card className="relative overflow-hidden p-5 sm:p-6">
      <button
        type="button"
        onClick={installLater}
        aria-label="Not now"
        title="Not now"
        className="text-muted hover:bg-ink/[0.06] hover:text-ink absolute top-3 right-3 grid size-9 place-items-center rounded-full transition-colors"
      >
        <X className="size-4" aria-hidden />
      </button>
      <div className="flex items-center gap-4 pr-8">
        <Image
          src="/icons/icon-192.png"
          alt=""
          width={52}
          height={52}
          unoptimized
          className="size-13 shrink-0 rounded-[14px] shadow-[0_8px_20px_-8px_rgb(10_10_10/0.5)]"
        />
        <div className="min-w-0">
          <h2 className="font-semibold">Get the space17 RMS app</h2>
          <p className="text-muted text-sm">
            Open it from your {where(device)}, like any other app.
          </p>
        </div>
      </div>
      {device.platform === "ios" && (
        <div className="mt-4">
          <IosSteps push={device.push === "needs-install"} />
        </div>
      )}
      {device.platform === "mac-safari" && (
        <p className="bg-ink/[0.035] mt-4 rounded-2xl p-4 text-sm leading-7">
          In Safari&apos;s menu bar, choose <SafariChip>File</SafariChip> then{" "}
          <SafariChip>Add to Dock</SafariChip>
        </p>
      )}
      {device.canPrompt && (
        <Button
          variant="brand"
          className="mt-4 w-full sm:w-auto"
          loading={busy}
          onClick={async () => {
            setBusy(true);
            if (await installApp())
              toast.success("Installed. Look for it on your " + where(device) + ".");
            setBusy(false);
          }}
        >
          <Download className="size-4" aria-hidden />
          Install app
        </Button>
      )}
    </Card>
  );
}

export function PushButton({ label = "Turn on notifications" }: { label?: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="brand"
      size="sm"
      loading={busy}
      onClick={async () => {
        setBusy(true);
        const result = await enablePush();
        setBusy(false);
        if (result.ok) toast.success("Notifications are on for this device.");
        else if (result.message) toast.error(result.message);
      }}
    >
      {label}
    </Button>
  );
}

function PushCard({ device }: { device: DeviceState }) {
  return (
    <Card className="flex items-start gap-4 p-5 sm:items-center sm:gap-5 sm:p-6">
      <span className="bg-brand-soft text-brand relative grid size-14 shrink-0 place-items-center rounded-2xl">
        <Bell className="size-7" aria-hidden />
        <span className="bg-brand absolute top-3 right-3.5 size-2.5 rounded-full ring-2 ring-white dark:ring-neutral-900" />
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="text-lg font-semibold">Turn on notifications</h2>
        <p className="text-muted text-sm">
          Get an alert on this {thing(device)} the moment something needs you, like an approval, a
          question or a payment.
        </p>
        <div className="mt-4">
          <PushButton label="Turn on" />
        </div>
      </div>
    </Card>
  );
}

/** On the dashboard: install the app, then turn on notifications. Each goes away once done. */
export function AppCards() {
  const device = useDevice();
  if (!device.ready) return null;
  const install =
    !device.installed &&
    !device.installLater &&
    (device.canPrompt || device.platform === "ios" || device.platform === "mac-safari");
  const push = device.push === "off";
  if (!install && !push) return null;
  return (
    <div className="mb-6 space-y-4">
      {install && (
        <div data-testid="install-card">
          <InstallCard device={device} />
        </div>
      )}
      {push && (
        <div data-testid="push-card">
          <PushCard device={device} />
        </div>
      )}
    </div>
  );
}
