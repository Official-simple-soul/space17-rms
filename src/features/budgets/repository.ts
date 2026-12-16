import "server-only";
import { createClient } from "@/lib/supabase/server";
import { monthReport } from "./month-report";
import { budget } from "./schema";

/** A month's budget; with no month, the one being prepared now. */
export async function getBudget(orgId: string, month: string | null) {
  const { data, error } = await (
    await createClient()
  ).rpc("get_budget", { p_org: orgId, ...(month ? { p_month: month } : {}) });
  if (error) throw new Error("Could not load the budget");
  return budget.parse(data);
}

/** Money per unit, budget against actual, changes and every expense for a month. */
export async function getMonthReport(orgId: string, month: string) {
  const { data, error } = await (
    await createClient()
  ).rpc("get_month_report", { p_org: orgId, p_month: month });
  if (error) throw new Error("Could not load the monthly report");
  return monthReport.parse(data);
}
