"use client";

import { useState } from "react";
import { Card } from "@/components/ui/surface";
import { formatMoney, formatMonth } from "@/lib/format";
import { cn } from "@/lib/utils";

/** One series, so one hue: the validated default blue, never the brand red used for warnings. */
const SERIES = "#257de0";

export type Bucket = { key: string; label: string; total: number; lines: number };

const compact = (minor: number, currency: string) =>
  new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency,
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(minor / 100);

/** Rounded-up axis top with three even steps. */
function niceMax(value: number) {
  if (value <= 0) return 100;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find((s) => s * power * 3 >= value)! * power;
  return step * 3;
}

export function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <Card className="p-5">
      <p className="text-muted text-sm">{label}</p>
      <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
      {note && <p className="text-muted mt-1 text-xs">{note}</p>}
    </Card>
  );
}

/** Spending each month as columns, with a tooltip on hover or focus. */
export function MonthColumns({ months, currency }: { months: Bucket[]; currency: string }) {
  const [active, setActive] = useState<string | null>(null);
  const top = niceMax(Math.max(...months.map((m) => m.total)));
  const ticks = [3, 2, 1, 0].map((i) => (top / 3) * i);
  return (
    <Card className="p-6">
      <h2 className="font-semibold">Spent each month</h2>
      <p className="text-muted mt-1 text-sm">Accepted expenses, by the date they were spent.</p>
      <div className="mt-6 flex h-56 gap-2" role="group" aria-label="Spent each month">
        <div className="text-muted relative mb-6 w-14 shrink-0 text-right text-[11px] tabular-nums">
          {ticks.map((t, i) => (
            <span
              key={t}
              className="absolute right-0 -translate-y-1/2"
              style={{ top: `${(i / (ticks.length - 1)) * 100}%` }}
            >
              {compact(t, currency)}
            </span>
          ))}
        </div>
        <div className="relative flex-1">
          <div
            aria-hidden
            className="absolute inset-x-0 top-0 bottom-6 flex flex-col justify-between"
          >
            {ticks.map((t) => (
              <div
                key={t}
                className={cn("border-t", t === 0 ? "border-ink/25" : "border-ink/[0.06]")}
              />
            ))}
          </div>
          <ol className="absolute inset-0 flex items-stretch gap-0.5">
            {months.map((m) => {
              const height = (m.total / top) * 100;
              const on = active === m.key;
              return (
                <li key={m.key} className="relative flex flex-1 flex-col items-center">
                  <button
                    type="button"
                    className="group flex w-full flex-1 items-end justify-center pb-0 outline-none"
                    aria-label={`${formatMonth(m.key)}: ${formatMoney(m.total, currency)}, ${m.lines} expenses`}
                    onMouseEnter={() => setActive(m.key)}
                    onMouseLeave={() => setActive(null)}
                    onFocus={() => setActive(m.key)}
                    onBlur={() => setActive(null)}
                  >
                    <span
                      className="block w-full max-w-6 rounded-t-[4px] transition-opacity"
                      style={{
                        height: `${height}%`,
                        minHeight: m.total > 0 ? 2 : 0,
                        background: SERIES,
                        opacity: active && !on ? 0.45 : 1,
                      }}
                    />
                  </button>
                  <span className="text-muted mt-1.5 h-4.5 text-[11px]">
                    {formatMonth(m.key).slice(0, 3)}
                  </span>
                  {on && (
                    <span
                      role="tooltip"
                      className="glass pointer-events-none absolute bottom-full z-10 mb-1 rounded-lg border px-3 py-2 text-xs whitespace-nowrap shadow-lg"
                    >
                      <strong className="block">{formatMonth(m.key)}</strong>
                      <span className="tabular-nums">{formatMoney(m.total, currency)}</span>
                      <span className="text-muted block">{m.lines} expenses</span>
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      </div>
      <details className="mt-5 text-sm">
        <summary className="text-muted cursor-pointer text-xs font-medium">Show as a table</summary>
        <table className="mt-3 w-full text-left text-sm">
          <thead className="text-muted text-xs">
            <tr>
              <th className="py-1 font-medium">Month</th>
              <th className="py-1 text-right font-medium">Expenses</th>
              <th className="py-1 text-right font-medium">Spent</th>
            </tr>
          </thead>
          <tbody>
            {months.map((m) => (
              <tr key={m.key} className="border-line border-t">
                <td className="py-1.5">{formatMonth(m.key)}</td>
                <td className="py-1.5 text-right tabular-nums">{m.lines}</td>
                <td className="py-1.5 text-right tabular-nums">{formatMoney(m.total, currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </Card>
  );
}

/** A ranked list of thin bars: departments or categories. The amount is written at each bar's end. */
export function BarList({
  title,
  buckets,
  currency,
  limit = 8,
}: {
  title: string;
  buckets: Bucket[];
  currency: string;
  limit?: number;
}) {
  const sorted = [...buckets].sort((a, b) => b.total - a.total);
  const shown = sorted.slice(0, limit);
  const rest = sorted.slice(limit);
  if (rest.length)
    shown.push({
      key: "other",
      label: `Other (${rest.length})`,
      total: rest.reduce((s, b) => s + b.total, 0),
      lines: rest.reduce((s, b) => s + b.lines, 0),
    });
  const top = Math.max(1, ...shown.map((b) => b.total));
  return (
    <Card className="p-6">
      <h2 className="font-semibold">{title}</h2>
      <ul className="mt-5 space-y-3.5" aria-label={title}>
        {shown.map((b) => (
          <li
            key={b.key}
            className="group"
            title={`${b.label}: ${formatMoney(b.total, currency)}, ${b.lines} expenses`}
          >
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="truncate">{b.label}</span>
              <span className="font-medium tabular-nums">{formatMoney(b.total, currency)}</span>
            </div>
            <div className="bg-ink/[0.05] mt-1.5 h-2 overflow-hidden rounded-full">
              <div
                className="h-full rounded-full transition-[width] duration-500 group-hover:opacity-80"
                style={{ width: `${(b.total / top) * 100}%`, background: SERIES }}
              />
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
