"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { badFile, uploadInput, type UploadStart } from "@/features/files/schema";
import { uploadLink } from "@/features/files/start";
import { deliverSoon } from "@/features/notifications/deliver";
import { failure, invalid, type ActionState } from "@/lib/action-state";
import { redirectWith } from "@/lib/flash";
import { deleteFiles } from "@/lib/files/storage";
import { parseSaved, readJson } from "@/lib/rpc-json";
import { getOrganisation } from "@/features/organisations/repository";
import { todayIn } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { checkRows, IMPORT_LIMIT, type ImportRow } from "./import";
import { getImportBatch, getImportChoices } from "./repository";
import { draftSchema, fileKind, funding, type Draft } from "./schema";
import { MAX_UPLOAD, readSheet } from "./sheet";

const lock = z.coerce.number().int();
const reason = z.string().trim().min(5, "Give a reason of at least 5 characters.").max(1000);
const refresh = () => revalidatePath("/o/[orgSlug]", "layout");

type SaveResult =
  { ok: true; id: string; version: number } | { ok: false; message: string; stale: boolean };

export async function saveExpense(input: Draft): Promise<SaveResult> {
  const parsed = draftSchema.safeParse(input);
  if (!parsed.success)
    return {
      ok: false,
      message: "Something here can't be saved. Check the date, long text and amounts.",
      stale: false,
    };
  const v = parsed.data;
  // Generated types don't mark nullable arguments.
  const { data, error } = await (
    await createClient()
  ).rpc("save_expense", {
    p_org: v.orgId,
    p_id: v.id as string,
    p_category: null as never,
    p_department: v.departmentId as string,
    p_request: v.requestId as string,
    p_date: v.date as string,
    p_description: v.description,
    p_seller: v.seller,
    p_location: v.location,
    p_phone: v.phone,
    p_funding: v.funding,
    p_no_receipt: v.noReceipt,
    p_reason: v.reason,
    p_items: v.items,
    p_lock: v.lock as number,
    p_receipt_kind: v.receiptKind as string,
  });
  if (error)
    return {
      ok: false,
      message: failure(error).message!,
      stale: ["stale_expense", "expense_locked", "not_found"].includes(error.message),
    };
  return { ok: true, ...parseSaved(data) };
}

export async function submitExpense(
  id: string,
  version: number,
): Promise<{ ok: boolean; message?: string }> {
  if (!z.uuid().safeParse(id).success || !Number.isInteger(version))
    return { ok: false, message: "Something went wrong. Please try again." };
  const { error } = await (
    await createClient()
  ).rpc("submit_expense", { p_id: id, p_lock: version });
  if (error) return { ok: false, message: failure(error).message };
  deliverSoon();
  refresh();
  return { ok: true };
}

export async function deleteExpense(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z
    .object({ slug: z.string().regex(/^[a-z0-9-]+$/), id: z.uuid() })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const { data, error } = await (
    await createClient()
  ).rpc("delete_expense", { p_id: input.data.id });
  if (error) return failure(error);
  await deleteFiles(data);
  refresh();
  return redirectWith(`/o/${input.data.slug}/expenses`, "Expense deleted.");
}

export async function withdrawExpense(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z.object({ id: z.uuid(), lock }).safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const { error } = await (
    await createClient()
  ).rpc("withdraw_expense", { p_id: input.data.id, p_lock: input.data.lock });
  refresh();
  return error ? failure(error) : { ok: true, message: "Expense withdrawn." };
}

export async function decideExpense(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z
    .object({
      id: z.uuid(),
      lock,
      decision: z.enum(["accept", "return", "reject"]),
      reason: z.string().trim().max(1000).default(""),
    })
    .refine((v) => v.decision === "accept" || v.reason.length >= 5, {
      path: ["reason"],
      message: "Give a reason of at least 5 characters.",
    })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const v = input.data;
  const { error } = await (
    await createClient()
  ).rpc("decide_expense", {
    p_id: v.id,
    p_lock: v.lock,
    p_action: v.decision,
    p_reason: v.reason,
  });
  refresh();
  if (error) return failure(error);
  deliverSoon();
  return {
    ok: true,
    message: {
      accept: "Accepted into the report.",
      return: "Returned for changes.",
      reject: "Rejected.",
    }[v.decision],
  };
}

export async function acceptReady(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z
    .object({
      orgId: z.uuid(),
      lines: z
        .array(z.object({ id: z.uuid(), lock_version: z.number().int() }))
        .min(1)
        .max(100),
    })
    .safeParse({ orgId: form.get("orgId"), lines: readJson(form.get("lines")) });
  if (!input.success) return invalid(input.error);
  const { data, error } = await (
    await createClient()
  ).rpc("accept_expenses", { p_org: input.data.orgId, p_lines: input.data.lines });
  refresh();
  if (error) return failure(error);
  deliverSoon();
  return { ok: true, message: `${data} accepted into the report.` };
}

export async function removeFromReport(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z.object({ id: z.uuid(), lock, reason }).safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const { error } = await (
    await createClient()
  ).rpc("remove_report_line", {
    p_id: input.data.id,
    p_lock: input.data.lock,
    p_reason: input.data.reason,
  });
  refresh();
  if (error) return failure(error);
  deliverSoon();
  return { ok: true, message: "Removed from the report and returned." };
}

const fileInput = uploadInput.extend({ expenseId: z.uuid(), kind: fileKind });

export async function startExpenseFile(input: z.input<typeof fileInput>): Promise<UploadStart> {
  const parsed = fileInput.safeParse(input);
  if (!parsed.success) return badFile;
  const v = parsed.data;
  return uploadLink(
    await (
      await createClient()
    ).rpc("start_expense_file", {
      p_expense: v.expenseId,
      p_kind: v.kind,
      p_name: v.name,
      p_mime: v.type,
      p_size: v.size,
    }),
  );
}

export type ImportPreview = { ok: true; rows: ImportRow[] } | { ok: false; message: string };

/** Reads an uploaded sheet and checks every row. Nothing is saved. */
export async function previewImport(form: FormData): Promise<ImportPreview> {
  const org = z.uuid().safeParse(form.get("orgId"));
  const file = form.get("file");
  if (!org.success || !(file instanceof File))
    return { ok: false, message: "Choose a file to upload." };
  if (!/\.xlsx$/i.test(file.name))
    return { ok: false, message: "Upload an .xlsx file, like the template." };
  if (file.size > MAX_UPLOAD)
    return { ok: false, message: "This file is too big. Use the template." };
  const sheet = await readSheet(new Uint8Array(await file.arrayBuffer()));
  if (!sheet.ok) return sheet;
  const [choices, details] = await Promise.all([
    getImportChoices(org.data),
    getOrganisation(org.data),
  ]);
  if (!choices.departments.length)
    return { ok: false, message: "Ask an admin to add you to a unit first." };
  return {
    ok: true,
    rows: checkRows(
      sheet.rows,
      choices,
      todayIn(details.timezone),
      details.receipt_required_from_minor,
      details.receipts_optional_before,
    ),
  };
}

const importRow = z.object({
  date: z.iso.date(),
  description: z.string().trim().min(3).max(200),
  seller: z.string().trim().min(2).max(120),
  phone: z.string().trim().max(20),
  department: z.object({ id: z.uuid() }),
  amountMinor: z.number().int().positive().max(100_000_000_000),
  funding,
  noReceipt: z.boolean(),
  receiptKind: z.enum(["seller", "voucher"]).nullable(),
  reason: z.string().trim().max(500),
});

/** Saves the checked rows as drafts and returns where to add their receipts. */
export async function createImport(
  orgId: string,
  rows: ImportRow[],
): Promise<{ ok: true; batch: string } | { ok: false; message: string }> {
  const parsed = z
    .object({ orgId: z.uuid(), rows: z.array(importRow).min(1).max(IMPORT_LIMIT) })
    .safeParse({ orgId, rows });
  if (!parsed.success)
    return { ok: false, message: "Some rows couldn't be read. Upload the sheet again." };
  const { data, error } = await (
    await createClient()
  ).rpc("import_expenses", {
    p_org: parsed.data.orgId,
    p_rows: parsed.data.rows.map((r) => ({
      date: r.date,
      description: r.description,
      seller: r.seller,
      phone: r.phone,
      department: r.department.id,
      amount_minor: r.amountMinor,
      funding: r.funding,
      no_receipt: r.noReceipt,
      receipt_kind: r.receiptKind,
      reason: r.reason,
    })),
  });
  if (error) return { ok: false, message: failure(error).message! };
  refresh();
  return { ok: true, batch: data };
}

/** Sends every finished expense from one upload to the head of unit. */
export async function sendImported(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z.object({ orgId: z.uuid(), batch: z.uuid() }).safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const supabase = await createClient();
  const rows = await getImportBatch(input.data.orgId, input.data.batch);
  let sent = 0;
  const problems: string[] = [];
  for (const r of rows.filter((r) => r.status === "draft" || r.status === "returned")) {
    if (!r.no_receipt && !r.receipts) continue;
    const { error } = await supabase.rpc("submit_expense", { p_id: r.id, p_lock: r.lock_version });
    if (error) problems.push(`${r.description}: ${failure(error).message}`);
    else sent++;
  }
  refresh();
  if (sent) deliverSoon();
  if (!sent && !problems.length) return { ok: false, message: "Add the missing receipts first." };
  if (problems.length)
    return {
      ok: false,
      message: `${sent ? `${sent} sent. ` : ""}${problems.length} couldn't be sent. ${problems[0]}`,
    };
  return { ok: true, message: sent === 1 ? "1 expense sent." : `${sent} expenses sent.` };
}

/** Puts drafts bought on the same receipt into the expense that has the receipt, as its items. */
export async function joinExpenses(
  target: string,
  sources: string[],
): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  const input = z
    .object({ target: z.uuid(), sources: z.array(z.uuid()).min(1).max(49) })
    .safeParse({ target, sources });
  if (!input.success) return { ok: false, message: "Choose the expenses this receipt covers." };
  const { data, error } = await (
    await createClient()
  ).rpc("join_expenses", { p_target: input.data.target, p_sources: input.data.sources });
  if (error) return { ok: false, message: failure(error).message! };
  await deleteFiles(data);
  refresh();
  const n = input.data.sources.length;
  return {
    ok: true,
    message: n === 1 ? "Added to that receipt." : `${n} expenses added to this receipt.`,
  };
}

/** Takes one item out of a joined expense and makes it its own draft again. */
export async function splitExpenseItem(
  line: string,
  position: number,
): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  const input = z
    .object({ line: z.uuid(), position: z.number().int().min(1).max(50) })
    .safeParse({ line, position });
  if (!input.success) return { ok: false, message: "That item couldn't be found." };
  const { error } = await (
    await createClient()
  ).rpc("split_expense_item", { p_line: input.data.line, p_position: input.data.position });
  if (error) return { ok: false, message: failure(error).message! };
  refresh();
  return { ok: true, message: "Taken out. It needs its own receipt now." };
}

/** Deletes the drafts from one upload that were never sent, with their files. */
export async function discardImported(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z
    .object({ orgId: z.uuid(), batch: z.uuid(), slug: z.string().regex(/^[a-z0-9-]+$/) })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const supabase = await createClient();
  const rows = await getImportBatch(input.data.orgId, input.data.batch);
  let removed = 0;
  for (const r of rows.filter((r) => r.status === "draft")) {
    const { data, error } = await supabase.rpc("delete_expense", { p_id: r.id });
    if (error) continue;
    await deleteFiles(data);
    removed++;
  }
  refresh();
  const sent = rows.filter((r) => r.status !== "draft").length;
  return redirectWith(
    `/o/${input.data.slug}/expenses`,
    `${removed === 1 ? "1 draft" : `${removed} drafts`} discarded.${sent ? ` ${sent} sent.` : ""}`,
  );
}
