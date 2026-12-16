import { FileSpreadsheet, Send } from "lucide-react";
import Link from "next/link";
import { DownloadLink } from "@/components/ui/download-link";
import { Badge, Card, EmptyState, Notice } from "@/components/ui/surface";
import { StatusBadge } from "@/features/requests/components/status-badge";
import { formatDate, formatDateTime, formatMoney, formatMonth } from "@/lib/format";
import { cn } from "@/lib/utils";
import { budgetAmount, stageOf, summarise, type Budget, type BudgetItem } from "../schema";
import { SendBudget } from "./send-budget";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A month's budget: totals per unit, then every item, with what to send and when. */
export function BudgetView({
  orgId,
  slug,
  budget,
  timezone,
}: {
  orgId: string;
  slug: string;
  budget: Budget;
  timezone: string;
}) {
  const money = (minor: number) => formatMoney(minor, budget.currency);
  const { departments, totals } = summarise(budget.items);
  const last = budget.sends.at(-1);
  const month = formatMonth(budget.month);
  const byDepartment = Object.groupBy(budget.items, (i) => i.department ?? "No department");

  return (
    <div className="space-y-6">
      <Card className="p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="font-semibold">{month} budget</h2>
            <p className="text-muted mt-1 text-sm">
              Units send their items by {formatDate(budget.due_date)}.
            </p>
            <p className="mt-3 text-2xl font-semibold tabular-nums" data-testid="budget-total">
              {money(totals.total)}
            </p>
            <p className="text-muted text-sm">
              {plural(totals.items, "item")}
              {totals.waiting > 0 && ` · ${money(totals.waiting)} still waiting for approval`}
            </p>
          </div>
          {totals.items > 0 && (
            <div className="flex flex-wrap gap-2">
              <DownloadLink href={`/o/${slug}/budget/export?month=${budget.month}`}>
                Download Excel
              </DownloadLink>
              {budget.can_send && (
                <SendBudget
                  orgId={orgId}
                  month={budget.month}
                  again={Boolean(last)}
                  waiting={budget.items.filter((i) => stageOf(i.status) === "waiting").length}
                  total={money(totals.total)}
                />
              )}
            </div>
          )}
        </div>
        {last ? (
          <div className="mt-5">
            <Notice>
              <span className="flex items-start gap-2" data-testid="budget-sent">
                <Send className="mt-0.5 size-4 shrink-0" aria-hidden />
                <span>
                  Sent {formatDateTime(last.sent_at, timezone)} by {last.by}:{" "}
                  {plural(last.count, "item")}, {money(last.total_minor)}
                  {budget.sends.length > 1 && ` (sent ${budget.sends.length} times)`}.
                  {totals.added > 0 &&
                    ` ${plural(totals.added, "item")} added since then ${totals.added === 1 ? "is" : "are"} marked below.`}
                  {last.note && <span className="text-muted block">Note: {last.note}</span>}
                </span>
              </span>
            </Notice>
          </div>
        ) : null}
      </Card>

      {budget.items.length === 0 ? (
        <Card>
          <EmptyState
            icon={FileSpreadsheet}
            title={`Nothing in the ${month} budget yet`}
            description="Requests sent for this month appear here, one unit at a time, as soon as they're sent for approval."
          />
        </Card>
      ) : (
        <>
          <Card className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Budget by unit</caption>
              <thead className="border-line text-muted border-b text-left text-xs">
                <tr>
                  <th className="px-5 py-3 font-medium">Unit</th>
                  <th className="px-5 text-right font-medium">Items</th>
                  <th className="hidden px-5 text-right font-medium sm:table-cell">Approved</th>
                  <th className="hidden px-5 text-right font-medium sm:table-cell">Waiting</th>
                  <th className="px-5 text-right font-medium">Total</th>
                </tr>
              </thead>
              <tbody className="divide-line divide-y">
                {departments.map((d) => (
                  <tr key={d.department}>
                    <td className="px-5 py-3.5 font-medium">{d.department}</td>
                    <td className="px-5 text-right tabular-nums">{d.items}</td>
                    <td className="hidden px-5 text-right tabular-nums sm:table-cell">
                      {money(d.approved)}
                    </td>
                    <td className="hidden px-5 text-right tabular-nums sm:table-cell">
                      {money(d.waiting)}
                    </td>
                    <td className="px-5 text-right font-medium tabular-nums">{money(d.total)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-line border-t font-semibold">
                <tr>
                  <td className="px-5 py-3.5">All units</td>
                  <td className="px-5 text-right tabular-nums">{totals.items}</td>
                  <td className="hidden px-5 text-right tabular-nums sm:table-cell">
                    {money(totals.approved)}
                  </td>
                  <td className="hidden px-5 text-right tabular-nums sm:table-cell">
                    {money(totals.waiting)}
                  </td>
                  <td className="px-5 text-right tabular-nums">{money(totals.total)}</td>
                </tr>
              </tfoot>
            </table>
          </Card>

          {departments.map((d) => (
            <Card key={d.department} className="p-0">
              <h2 className="border-line border-b px-5 py-4 font-semibold">{d.department}</h2>
              <ul className="divide-line divide-y" aria-label={`${d.department} items`}>
                {sortItems(byDepartment[d.department] ?? []).map((item) => (
                  <ItemRow key={item.id} item={item} slug={slug} money={money} />
                ))}
              </ul>
            </Card>
          ))}
        </>
      )}
    </div>
  );
}

/** Items still in the budget first; those taken out at the end. */
function sortItems(items: BudgetItem[]) {
  return items.toSorted(
    (a, b) => Number(stageOf(a.status) === "dropped") - Number(stageOf(b.status) === "dropped"),
  );
}

function ItemRow({
  item,
  slug,
  money,
}: {
  item: BudgetItem;
  slug: string;
  money: (minor: number) => string;
}) {
  const dropped = stageOf(item.status) === "dropped";
  const reduced =
    stageOf(item.status) === "approved" &&
    item.approved_minor !== null &&
    item.approved_minor !== item.total_minor;
  return (
    <li
      className={cn(
        "flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5",
        dropped && "opacity-60",
      )}
    >
      <div className="min-w-0 flex-1">
        <Link href={`/o/${slug}/requests/${item.id}`} className="font-medium hover:underline">
          {item.title}
        </Link>
        <span className="text-muted block text-xs">
          {[item.number, item.requester, item.category].filter(Boolean).join(" · ")}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {item.added_after_budget && !dropped && <Badge tone="alert">Added after sending</Badge>}
        <StatusBadge status={item.status} provision={item.provision ?? undefined} />
      </div>
      <div className="w-36 text-right tabular-nums">
        <span className={cn(dropped && "line-through")}>
          {money(dropped ? item.total_minor : budgetAmount(item))}
        </span>
        {reduced && (
          <span className="text-muted block text-xs">asked {money(item.total_minor)}</span>
        )}
      </div>
    </li>
  );
}
