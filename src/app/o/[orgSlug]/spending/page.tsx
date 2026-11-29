import { ChartColumn } from "lucide-react";
import type { Metadata } from "next";
import { Card, EmptyState, PageHeader } from "@/components/ui/surface";
import { LinkTabs } from "@/components/ui/tabs";
import { getOrganisation } from "@/features/organisations/repository";
import {
  BarList,
  MonthColumns,
  Tile,
  type Bucket,
} from "@/features/spending/components/spending-charts";
import { getSpending, type SpendingRow } from "@/features/spending/repository";
import { requireSection } from "@/lib/auth/access";
import { formatDate, formatMoney, formatMonth, todayIn } from "@/lib/format";

export const metadata: Metadata = { title: "Spending" };

const PERIODS = ["3", "6", "12"] as const;

function group(rows: SpendingRow[], key: (r: SpendingRow) => [string, string]) {
  const map = new Map<string, Bucket>();
  for (const r of rows) {
    const [id, label] = key(r);
    const b = map.get(id) ?? { key: id, label, total: 0, lines: 0 };
    b.total += r.total;
    b.lines += r.lines;
    map.set(id, b);
  }
  return [...map.values()];
}

/** The first day of each month in the period, oldest first. */
function monthsBack(today: string, count: number) {
  const [y, m] = today.split("-").map(Number);
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - (count - 1 - i), 1));
    return d.toISOString().slice(0, 10);
  });
}

export default async function SpendingPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/spending">) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const { organisation } = await requireSection(orgSlug, "spending");
  const period = PERIODS.find((p) => p === query.months) ?? "6";
  const [details, rows] = await Promise.all([
    getOrganisation(organisation.id),
    getSpending(organisation.id, Number(period)),
  ]);
  const { currency } = details;
  const today = todayIn(details.timezone);
  const months = monthsBack(today, Number(period));
  const byMonth = new Map(group(rows, (r) => [r.month, r.month]).map((b) => [b.key, b]));
  const columns = months.map((m) => byMonth.get(m) ?? { key: m, label: m, total: 0, lines: 0 });
  const total = rows.reduce((s, r) => s + r.total, 0);
  const lines = rows.reduce((s, r) => s + r.lines, 0);
  const missing = rows.reduce((s, r) => s + r.withoutReceipt, 0);
  const [thisMonth, lastMonth] = [columns.at(-1)!, columns.at(-2)];
  const change =
    lastMonth && lastMonth.total > 0
      ? Math.round(((thisMonth.total - lastMonth.total) / lastMonth.total) * 100)
      : null;

  return (
    <>
      <PageHeader
        title="Spending"
        description="Where the money went: expenses accepted into reports, for the departments you can see."
      />
      <LinkTabs
        label="Period"
        current={period}
        tabs={PERIODS.map((p) => ({
          id: p,
          label: `Last ${p} months`,
          href: `/o/${orgSlug}/spending?months=${p}`,
        }))}
      />
      {lines === 0 ? (
        <Card>
          <EmptyState
            icon={ChartColumn}
            title="Nothing spent yet in this period"
            description="Expenses appear here once a head of department accepts them into a report."
          />
        </Card>
      ) : (
        <div className="stagger space-y-6">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Tile
              label={`This month (${formatMonth(thisMonth.key).split(" ")[0]})`}
              value={formatMoney(thisMonth.total, currency)}
              note={
                change === null
                  ? `${thisMonth.lines} expenses`
                  : `${change > 0 ? "+" : ""}${change}% on last month`
              }
            />
            <Tile
              label="Last month"
              value={formatMoney(lastMonth?.total ?? 0, currency)}
              note={`${lastMonth?.lines ?? 0} expenses`}
            />
            <Tile
              label={`Last ${period} months`}
              value={formatMoney(total, currency)}
              note={`${lines} expenses`}
            />
            <Tile
              label="With a receipt"
              value={`${Math.round(((lines - missing) / lines) * 100)}%`}
              note={missing ? `${missing} without one` : "Every expense has one"}
            />
          </div>
          <MonthColumns months={columns} currency={currency} />
          <div className="grid gap-6 lg:grid-cols-2">
            <BarList
              title="By department"
              currency={currency}
              buckets={group(rows, (r) => [r.departmentId, r.department])}
            />
            <BarList
              title="By category"
              currency={currency}
              buckets={group(rows, (r) => [r.category, r.category])}
            />
          </div>
          <p className="text-muted text-xs">
            Updated {formatDate(today)}. Amounts are as entered, before report corrections.
          </p>
        </div>
      )}
    </>
  );
}
