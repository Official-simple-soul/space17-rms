"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import { THEME_KEY, type Theme } from "./theme";

const query = () => matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

function read(): Theme {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}

function apply(theme: Theme) {
  const dark = theme === "dark" || (theme === "system" && query().matches);
  document.documentElement.classList.toggle("dark", dark);
}

function save(theme: Theme) {
  try {
    if (theme === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Private browsing can block storage; the choice still applies until the page reloads.
  }
  apply(theme);
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Other tabs, and the device switching between light and dark.
  const onStorage = (e: StorageEvent) => e.key === THEME_KEY && (apply(read()), listener());
  const onDevice = () => (apply(read()), listener());
  addEventListener("storage", onStorage);
  query().addEventListener("change", onDevice);
  return () => {
    listeners.delete(listener);
    removeEventListener("storage", onStorage);
    query().removeEventListener("change", onDevice);
  };
}

/** The saved choice, and whether the page is dark right now. */
function useTheme() {
  const theme = useSyncExternalStore(subscribe, read, () => "system" as Theme);
  const dark = useSyncExternalStore(
    subscribe,
    () => document.documentElement.classList.contains("dark"),
    () => false,
  );
  return { theme, dark };
}

/** One tap between light and dark. */
export function ThemeButton({ className }: { className?: string }) {
  const { dark } = useTheme();
  const Icon = dark ? Sun : Moon;
  const label = dark ? "Switch to light mode" : "Switch to dark mode";
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => save(dark ? "light" : "dark")}
      className={cn(
        "rounded-control grid size-10 shrink-0 place-items-center transition-colors",
        className,
      )}
    >
      <Icon className="size-4.5" aria-hidden />
    </button>
  );
}

const CHOICES = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "Match my device", icon: Monitor },
] as const;

/** Light, dark, or whatever the device uses. Saved on this device only. */
export function ThemeChoice() {
  const { theme } = useTheme();
  return (
    <div role="radiogroup" aria-label="Appearance" className="flex flex-wrap gap-2">
      {CHOICES.map(({ value, label, icon: Icon }) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={theme === value}
          onClick={() => save(value)}
          className={cn(
            "rounded-control inline-flex h-10 items-center gap-2 border px-3.5 text-sm font-medium transition-colors",
            theme === value
              ? "border-brand/50 bg-brand-soft text-brand-strong"
              : "border-ink/10 bg-paper/60 hover:bg-paper/90",
          )}
        >
          <Icon className="size-4" aria-hidden />
          {label}
        </button>
      ))}
    </div>
  );
}
