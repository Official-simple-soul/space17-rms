"use client";

import { Bell, Share, SquarePlus } from "lucide-react";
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

/** The install steps Apple requires; Safari has no install button for websites. */
function IosSteps({ push }: { push: boolean }) {
  return (
    <ol className="mt-3 space-y-2 text-sm">
      <li className="flex items-center gap-2">
        <span className="bg-ink/[0.06] grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold">
          1
        </span>
        Tap <Share className="size-4 text-[#0a84ff]" aria-label="Share" /> at the bottom (or top) of
        the screen
      </li>
      <li className="flex items-center gap-2">
        <span className="bg-ink/[0.06] grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold">
          2
        </span>
        Choose <SquarePlus className="size-4" aria-hidden />
        <strong className="font-semibold">Add to Home Screen</strong>, then Add
      </li>
      {push && (
        <li className="flex items-center gap-2">
          <span className="bg-ink/[0.06] grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold">
            3
          </span>
          Open it from your home screen to turn on notifications
        </li>
      )}
    </ol>
  );
}

function InstallCard({ device }: { device: DeviceState }) {
  const [busy, setBusy] = useState(false);
  return (
    <Card className="flex items-start gap-4 p-5 sm:items-center sm:gap-5 sm:p-6">
      <Image
        src="/icons/icon-192.png"
        alt=""
        width={56}
        height={56}
        unoptimized
        className="size-14 shrink-0 rounded-2xl shadow-[0_8px_20px_-8px_rgb(10_10_10/0.5)]"
      />
      <div className="min-w-0 flex-1">
        <h2 className="text-lg font-semibold">Get the space17 RMS app</h2>
        <p className="text-muted text-sm">
          Open it from your {where(device)} like any other app. No browser, no link to remember.
        </p>
        {device.platform === "ios" && <IosSteps push={device.push === "needs-install"} />}
        {device.platform === "mac-safari" && (
          <p className="mt-3 text-sm">
            In Safari&apos;s menu bar, choose <strong className="font-semibold">File</strong>, then{" "}
            <strong className="font-semibold">Add to Dock</strong>.
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          {device.canPrompt && (
            <Button
              variant="brand"
              size="sm"
              loading={busy}
              onClick={async () => {
                setBusy(true);
                if (await installApp())
                  toast.success("Installed. Look for it on your " + where(device) + ".");
                setBusy(false);
              }}
            >
              Install app
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={installLater}>
            Not now
          </Button>
        </div>
      </div>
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
