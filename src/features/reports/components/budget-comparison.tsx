"use client";

import { ActionForm } from "@/components/ui/action-form";
import { TextField } from "@/components/ui/field";
import { Badge, Card } from "@/components/ui/surface";
import { formatDate, formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import { explainVariance } from "../actions";
import type { ReportDetail } from "../schema";

/** How far spending is from the budget, as a share of the budget. Null when nothing was budgeted. */
export function difference(budgeted: number, spent: number) {
  if (budgeted === 0) return null;
  return Math.round(((spent - budgeted) / budgeted) * 100);
}

/**
 * The unit's budget for the month against what the report shows was spent. Spending well over or
 * under needs the head's reason before the report goes to Finance.
 */
export function BudgetComparison({ report: r }: { report: ReportDetail }) {
  if (!r.budget || !r.budget.lines.length) return null;
  const money = (minor: number) => formatMoney(minor, r.currency);
  const open = r.budget.lines.filter((l) => l.flagged && !l.note).length;
  return (
    <Card className="p-0" id="budget">
      <div className="border-line border-b p-6">
        <h2 className="font-semibold">Budget against spending</h2>
        <p className="text-muted mt-1 text-sm">
          {open
            ? r.can_explain_variances
              ? `Spending is more than ${r.budget.variance_pct}% away from the budget. Give a reason before sending.`
              : `Spending more than ${r.budget.variance_pct}% away from the budget needs a reason from the head of the unit.`
            : `Spending is within ${r.budget.variance_pct}% of the budget, or has a reason.`}
        </p>
      </div>
      <ul className="divide-line divide-y" aria-label="Budget against spending">
        {r.budget.lines.map((l) => {
          const diff = difference(l.budgeted_minor, l.spent_minor);
          return (
            <li key={l.key} className={cn("p-6", l.flagged && !l.note && "bg-brand-soft/30")}>
              <div className="flex flex-wrap items-baseline justify-between gap-3">
                <span className="font-medium">{r.department.name}</span>
                <span className="flex items-center gap-2 text-sm tabular-nums">
                  <span className="text-muted">
                    Budget {money(l.budgeted_minor)} · Spent {money(l.spent_minor)}
                  </span>
                  {l.flagged && (
                    <Badge tone={l.note ? "neutral" : "alert"}>
                      {diff === null ? "Not in budget" : `${diff > 0 ? "+" : ""}${diff}%`}
                    </Badge>
                  )}
                </span>
              </div>
              {l.note && (
                <p className="mt-2 text-sm">
                  {l.note}
                  <span className="text-muted block text-xs">
                    {l.noted_by}
                    {l.noted_at && `, ${formatDate(l.noted_at)}`}
                  </span>
                </p>
              )}
              {l.flagged && r.can_explain_variances && (
                <ActionForm
                  action={explainVariance}
                  submit={l.note ? "Update reason" : "Save reason"}
                  size="sm"
                  className="mt-3"
                >
                  {(state) => (
                    <>
                      <input type="hidden" name="reportId" value={r.id} />
                      <input type="hidden" name="category" value={l.key} />
                      <TextField
                        label={
                          diff === null
                            ? "Why was money spent without a budget?"
                            : `Why is spending ${diff > 0 ? "over" : "under"} the budget?`
                        }
                        name="note"
                        maxLength={500}
                        defaultValue={l.note ?? ""}
                        placeholder="Fuel prices went up mid-month"
                        errors={state.fieldErrors?.note}
                      />
                    </>
                  )}
                </ActionForm>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
