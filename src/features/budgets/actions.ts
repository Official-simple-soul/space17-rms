"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { failure, invalid, type ActionState } from "@/lib/action-state";
import { createClient } from "@/lib/supabase/server";

const refresh = () => revalidatePath("/o/[orgSlug]", "layout");
const month = z.iso.date().refine((v) => v.endsWith("-01"));

/** Records that the month's budget went to the funder, keeping a copy of what was in it. */
export async function sendBudget(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z
    .object({ orgId: z.uuid(), month, note: z.string().trim().max(500, "Keep the note short.") })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const { error } = await (
    await createClient()
  ).rpc("send_budget", {
    p_org: input.data.orgId,
    p_month: input.data.month,
    p_note: input.data.note,
  });
  if (error) return failure(error);
  refresh();
  return { ok: true, message: "Budget marked as sent." };
}

export async function setBudgetSettings(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z
    .object({
      orgId: z.uuid(),
      day: z.coerce.number("Choose a day.").int().min(1, "Choose a day from 1 to 28.").max(28),
      variance: z.coerce
        .number("Enter a percentage.")
        .int("Use a whole number.")
        .min(1, "Use a number from 1 to 100.")
        .max(100, "Use a number from 1 to 100."),
    })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const { error } = await (
    await createClient()
  ).rpc("set_budget_settings", {
    p_org: input.data.orgId,
    p_due_day: input.data.day,
    p_variance: input.data.variance,
  });
  if (error) return failure(error);
  refresh();
  return { ok: true, message: "Budget settings saved." };
}
