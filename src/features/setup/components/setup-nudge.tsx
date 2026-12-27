"use client";

import { ArrowDown } from "lucide-react";

/** Points to the setup checklist while steps are left: scrolls to it and makes it glow briefly. */
export function SetupNudge({ left }: { left: number }) {
  function show() {
    const setup = document.getElementById("setup");
    if (!setup) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    setup.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
    // Restart the glow each time.
    setup.classList.remove("attention-flash");
    void setup.offsetWidth;
    setup.classList.add("attention-flash");
    setup.querySelector<HTMLElement>("a")?.focus({ preventScroll: true });
  }
  return (
    <button
      type="button"
      onClick={show}
      className="glass rounded-control hover:bg-ink/[0.04] inline-flex h-9 items-center gap-2 border px-3.5 text-sm font-medium transition-colors"
    >
      <span className="bg-brand size-2 rounded-full" aria-hidden />
      Finish setting up
      <span className="text-muted">
        · {left} {left === 1 ? "step" : "steps"} left
      </span>
      <ArrowDown className="text-muted size-4" aria-hidden />
    </button>
  );
}
