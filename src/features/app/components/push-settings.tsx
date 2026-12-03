"use client";

import { BellOff, BellRing } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/surface";
import { sendTestPush } from "@/features/notifications/push-actions";
import { deviceEndpoint, disablePush, useDevice } from "../device";
import { PushButton } from "./app-cards";

/** Account → Notifications: on or off for this phone or computer, and a test. */
export function PushSettings() {
  const device = useDevice();
  const [busy, setBusy] = useState<"test" | "off" | null>(null);
  if (!device.ready) return <div className="bg-ink/[0.04] h-16 animate-pulse rounded-xl" />;
  const body = (() => {
    switch (device.push) {
      case "unsupported":
        return (
          <p className="text-muted text-sm">
            This browser can&apos;t show notifications. Try Chrome, Edge, Safari or Firefox.
          </p>
        );
      case "needs-install":
        return (
          <Notice>
            On iPhone and iPad, first add space17 RMS to your home screen: tap Share, then Add to
            Home Screen. Open it from there and turn notifications on here.
          </Notice>
        );
      case "denied":
        return (
          <Notice>
            Notifications are blocked for space17 RMS. Allow them in your browser or phone settings,
            then come back to this page.
          </Notice>
        );
      case "off":
        return (
          <div className="space-y-3">
            <p className="flex items-center gap-2 text-sm">
              <BellOff className="text-muted size-4" aria-hidden />
              Off for this device.
            </p>
            <PushButton />
          </div>
        );
      case "on":
        return (
          <div className="space-y-3">
            <p className="flex items-center gap-2 text-sm">
              <BellRing className="text-brand size-4" aria-hidden />
              On for this device.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                loading={busy === "test"}
                onClick={async () => {
                  setBusy("test");
                  const endpoint = await deviceEndpoint();
                  const result = await sendTestPush(endpoint);
                  setBusy(null);
                  if (result.ok) toast.success("Test sent. It should arrive in a few seconds.");
                  else toast.error(result.message);
                }}
              >
                Send a test
              </Button>
              <Button
                variant="ghost"
                size="sm"
                loading={busy === "off"}
                onClick={async () => {
                  setBusy("off");
                  await disablePush();
                  setBusy(null);
                  toast.success("Notifications are off for this device.");
                }}
              >
                Turn off
              </Button>
            </div>
          </div>
        );
    }
  })();
  return (
    <div className="space-y-3" data-testid="push-settings">
      {body}
      <p className="text-muted text-xs">
        Each phone and computer is set separately. Emails still arrive either way.
      </p>
    </div>
  );
}
