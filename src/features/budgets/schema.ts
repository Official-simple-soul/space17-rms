import { z } from "zod";
import { provision, requestStatus, type RequestStatus } from "@/features/requests/schema";

export const budgetItem = z.object({
  id: z.uuid(),
  number: z.string().nullable(),
  title: z.string(),
  purpose: z.string(),
  status: requestStatus,
  provision: provision.nullable(),
  department: z.string().nullable(),
  category: z.string().nullable(),
  requester: z.string(),
  needed_by: z.string().nullable(),
  supplier: z.string().nullable(),
  submitted_at: z.string().nullable(),
  total_minor: z.number(),
  approved_minor: z.number().nullable(),
  added_after_budget: z.boolean(),
  lines: z.array(
    z.object({
      description: z.string(),
      quantity: z.number(),
      unit_price_minor: z.number(),
      line_total_minor: z.number(),
      approved_minor: z.number().nullable(),
    }),
  ),
});
export type BudgetItem = z.infer<typeof budgetItem>;

export const budget = z.object({
  month: z.iso.date(),
  months: z.array(z.object({ month: z.iso.date(), sent: z.boolean() })),
  can_send: z.boolean(),
  due_date: z.iso.date(),
  currency: z.string(),
  sends: z.array(
    z.object({
      version: z.number(),
      sent_at: z.string(),
      by: z.string(),
      note: z.string().nullable(),
      total_minor: z.number(),
      count: z.number(),
    }),
  ),
  items: z.array(budgetItem),
});
export type Budget = z.infer<typeof budget>;

/** Where an item stands in the budget: agreed, still being decided, or no longer in it. */
export type Stage = "approved" | "waiting" | "dropped";

export function stageOf(status: RequestStatus): Stage {
  if (status === "pending" || status === "returned") return "waiting";
  if (status === "rejected" || status === "cancelled" || status === "draft") return "dropped";
  return "approved";
}

export const STAGES: Record<Stage, string> = {
  approved: "Approved",
  waiting: "Waiting for approval",
  dropped: "Not in budget",
};

/** What an item adds to the budget: the approved amount once agreed, what was asked until then. */
export function budgetAmount(item: Pick<BudgetItem, "status" | "total_minor" | "approved_minor">) {
  const stage = stageOf(item.status);
  if (stage === "dropped") return 0;
  if (stage === "approved") return item.approved_minor ?? item.total_minor;
  return item.total_minor;
}

/** A line's share of the budget, so a reduced line shows what was approved. */
export function lineAmount(item: Pick<BudgetItem, "status">, line: BudgetItem["lines"][number]) {
  return stageOf(item.status) === "approved"
    ? (line.approved_minor ?? line.line_total_minor)
    : line.line_total_minor;
}

export type DepartmentTotal = {
  department: string;
  items: number;
  approved: number;
  waiting: number;
  total: number;
  dropped: number;
  added: number;
};

/** One row per department, largest first, and the totals across them. */
export function summarise(items: BudgetItem[]) {
  const rows = new Map<string, DepartmentTotal>();
  for (const item of items) {
    const name = item.department ?? "No department";
    const row = rows.get(name) ?? {
      department: name,
      items: 0,
      approved: 0,
      waiting: 0,
      total: 0,
      dropped: 0,
      added: 0,
    };
    const stage = stageOf(item.status);
    if (stage === "dropped") row.dropped += 1;
    else {
      row.items += 1;
      row[stage] += budgetAmount(item);
      row.total += budgetAmount(item);
      if (item.added_after_budget) row.added += 1;
    }
    rows.set(name, row);
  }
  const departments = [...rows.values()].sort(
    (a, b) => b.total - a.total || a.department.localeCompare(b.department),
  );
  const sum = (key: "items" | "approved" | "waiting" | "total" | "dropped" | "added") =>
    departments.reduce((n, r) => n + r[key], 0);
  return {
    departments,
    totals: {
      items: sum("items"),
      approved: sum("approved"),
      waiting: sum("waiting"),
      total: sum("total"),
      dropped: sum("dropped"),
      added: sum("added"),
    },
  };
}
