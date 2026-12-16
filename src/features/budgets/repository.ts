import "server-only";
import { createClient } from "@/lib/supabase/server";
import { budget } from "./schema";

/** A month's budget; with no month, the one being prepared now. */
export async function getBudget(orgId: string, month: string | null) {
  const { data, error } = await (
    await createClient()
  ).rpc("get_budget", { p_org: orgId, ...(month ? { p_month: month } : {}) });
  if (error) throw new Error("Could not load the budget");
  return budget.parse(data);
}
