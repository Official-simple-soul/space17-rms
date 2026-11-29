"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { deliverSoon } from "@/features/notifications/deliver";
import { failure, invalid, type ActionState } from "@/lib/action-state";
import { draftReceiptDescription, aiConfigured } from "@/lib/ai/receipt-draft";
import { readStoredFile } from "@/lib/files/storage";
import { formatMoney } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

const refresh = () => revalidatePath("/o/[orgSlug]", "layout");

export async function issueReceipt(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z
    .object({
      lineId: z.uuid(),
      lock: z.coerce.number().int(),
      description: z.string().trim().max(200, "Keep it under 200 characters."),
    })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const { error } = await (
    await createClient()
  ).rpc("issue_internal_receipt", {
    p_line: input.data.lineId,
    p_lock: input.data.lock,
    p_description: input.data.description,
  });
  if (error) return failure(error);
  deliverSoon();
  refresh();
  return { ok: true, message: "Receipt issued." };
}

export async function voidReceipt(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z
    .object({
      id: z.uuid(),
      reason: z.string().trim().min(5, "Give a reason of at least 5 characters.").max(500),
    })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const { error } = await (
    await createClient()
  ).rpc("void_internal_receipt", { p_id: input.data.id, p_reason: input.data.reason });
  if (error) return failure(error);
  deliverSoon();
  refresh();
  return { ok: true, message: "Receipt voided. You can issue a new one." };
}

const draftContext = z.object({
  usage_id: z.uuid(),
  description: z.string(),
  seller: z.string(),
  location: z.string().nullable(),
  date: z.string().nullable(),
  total_minor: z.number(),
  currency: z.string(),
  no_receipt_reason: z.string().nullable(),
  category: z.string().nullable(),
  items: z.array(
    z.object({ description: z.string(), quantity: z.number(), unit_price_minor: z.number() }),
  ),
  files: z.array(z.object({ path: z.string(), mime: z.string(), kind: z.string() })),
});

/** Suggests clearer wording for what was bought. Nothing is saved; the person edits it and issues. */
export async function draftReceiptWording(
  lineId: string,
): Promise<{ ok: true; description: string } | { ok: false; message: string }> {
  if (!z.uuid().safeParse(lineId).success) return { ok: false, message: "Something went wrong." };
  if (!aiConfigured()) return { ok: false, message: "AI help isn't set up on this server yet." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("start_receipt_draft", { p_line: lineId });
  if (error) return { ok: false, message: failure(error).message! };
  const c = draftContext.parse(data);
  const finish = (ok: boolean, model = "", input = 0, output = 0) =>
    supabase.rpc("finish_receipt_draft", {
      p_usage: c.usage_id,
      p_ok: ok,
      p_model: model,
      p_input: input,
      p_output: output,
    });
  try {
    const files = (
      await Promise.all(
        c.files.map(async (f) => {
          const bytes = await readStoredFile(f.path);
          return bytes && { mime: f.mime, kind: f.kind, data: bytes };
        }),
      )
    ).filter((f) => f !== null);
    const money = (minor: number) => formatMoney(minor, c.currency);
    const result = await draftReceiptDescription({
      description: c.description,
      seller: c.seller,
      location: c.location,
      date: c.date,
      total: money(c.total_minor),
      category: c.category,
      reason: c.no_receipt_reason,
      items: c.items.map((i) => ({
        description: i.description,
        quantity: i.quantity,
        price: money(i.unit_price_minor),
      })),
      files,
    });
    await finish(result.ok, result.model, result.input, result.output);
    return result.ok
      ? { ok: true, description: result.description }
      : { ok: false, message: "AI couldn't suggest wording for this one. Write it yourself." };
  } catch (cause) {
    await finish(false);
    console.error("AI draft failed", cause instanceof Error ? cause.message : cause);
    return {
      ok: false,
      message: "AI help isn't available right now. Write it yourself or try later.",
    };
  }
}

export async function saveAiSettings(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z
    .object({
      orgId: z.uuid(),
      enabled: z.literal("on").optional(),
      limit: z.coerce
        .number({ error: "Enter a number." })
        .int("Enter a whole number.")
        .min(0, "Enter 0 or more.")
        .max(10_000, "Keep it at 10,000 or less."),
    })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const { error } = await (
    await createClient()
  ).rpc("set_ai", {
    p_org: input.data.orgId,
    p_enabled: input.data.enabled === "on",
    p_limit: input.data.limit,
  });
  if (error) return failure(error);
  refresh();
  return { ok: true, message: input.data.enabled ? "AI help is on." : "AI help is off." };
}
