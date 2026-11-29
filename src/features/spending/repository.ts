import "server-only";
import { createClient } from "@/lib/supabase/server";

export type SpendingRow = {
  month: string;
  departmentId: string;
  department: string;
  category: string;
  total: number;
  lines: number;
  withoutReceipt: number;
};

/** Accepted spending by month, department and category, for what the person may see. */
export async function getSpending(orgId: string, months: number): Promise<SpendingRow[]> {
  const { data, error } = await (
    await createClient()
  ).rpc("spending_summary", { p_org: orgId, p_months: months });
  if (error) throw new Error("Could not load spending");
  return data.map((r) => ({
    month: r.month,
    departmentId: r.department_id,
    department: r.department,
    category: r.category,
    total: r.total_minor,
    lines: r.lines,
    withoutReceipt: r.without_receipt,
  }));
}
