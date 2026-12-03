"use client";

import { useEffect } from "react";
import { startDevice } from "../device";

/** Registers the service worker once someone is signed in. Draws nothing. */
export function DeviceStarter() {
  useEffect(startDevice, []);
  return null;
}
