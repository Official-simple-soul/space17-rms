"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { messageInput } from "@/features/conversations/schema";
import { badFile, uploadInput, type UploadStart } from "@/features/files/schema";
import { uploadLink } from "@/features/files/start";
import { deliverSoon } from "@/features/notifications/deliver";
import { failure, invalid, type ActionState } from "@/lib/action-state";
import { redirectWith } from "@/lib/flash";
import { deleteFiles } from "@/lib/files/storage";
import { parseSaved, readJson } from "@/lib/rpc-json";
import { createClient } from "@/lib/supabase/server";
import { getOrganisation } from "@/features/organisations/repository";
import { todayIn } from "@/lib/format";
import { MAX_UPLOAD } from "@/lib/spreadsheet";
import { checkBudgetRows, checkRows, IMPORT_LIMIT, type ImportRow } from "./import";
import { getRequestOptions } from "./repository";
import { draftSchema, priority, PRIORITY_REASON_MAX, provision, type Draft } from "./schema";
import { readBudgetSheet, readSheet } from "./sheet";

const slug = z.string().regex(/^[a-z0-9-]+$/);
const lock = z.coerce.number().int();
const reason = z.string().trim().min(5, "Give a reason of at least 5 characters.").max(1000);
const refresh = () => revalidatePath("/o/[orgSlug]", "layout");

type SaveResult =
  { ok: true; id: string; version: number } | { ok: false; message: string; stale: boolean };

export async function saveDraft(input: Draft): Promise<SaveResult> {
  const parsed = draftSchema.safeParse(input);
  if (!parsed.success)
    return {
      ok: false,
      message: "Something here can't be saved. Check long text and amounts.",
      stale: false,
    };
  const v = parsed.data;
  const { data, error } = await (
    await createClient()
  ).rpc("save_request", {
    p_org: v.orgId,
    p_id: v.id as string,
    p_department: v.departmentId as string,
    p_category: null as never,
    p_title: v.title,
    p_purpose: v.purpose,
    p_needed_by: v.neededBy as string,
    p_supplier: v.supplier,
    p_provision: v.provision as string,
    p_budget_month: v.budgetMonth as string,
    p_priority: v.priority,
    p_priority_reason: v.priorityReason,
    p_items: v.items,
    p_lock: v.lock as number,
  });
  if (error)
    return {
      ok: false,
      message: failure(error).message!,
      stale: ["stale_request", "request_locked", "not_found"].includes(error.message),
    };
  return { ok: true, ...parseSaved(data) };
}

export async function submitRequest(
  id: string,
  version: number,
): Promise<{ ok: boolean; message?: string }> {
  if (!z.uuid().safeParse(id).success || !Number.isInteger(version))
    return { ok: false, message: "Something went wrong. Please try again." };
  const { error } = await (
    await createClient()
  ).rpc("submit_request", { p_id: id, p_lock: version });
  if (error) return { ok: false, message: failure(error).message };
  deliverSoon();
  refresh();
  return { ok: true };
}

const target = z.object({ slug, id: z.uuid() });

export async function deleteDraft(_: ActionState, form: FormData): Promise<ActionState> {
  const input = target.safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const { data, error } = await (await createClient()).rpc("delete_draft", { p_id: input.data.id });
  if (error) return failure(error);
  await deleteFiles(data);
  refresh();
  return redirectWith(`/o/${input.data.slug}/requests`, "Draft deleted.");
}

export async function withdrawRequest(_: ActionState, form: FormData): Promise<ActionState> {
  const input = target.extend({ lock, reason }).safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const { error } = await (
    await createClient()
  ).rpc("withdraw_request", {
    p_id: input.data.id,
    p_lock: input.data.lock,
    p_reason: input.data.reason,
  });
  if (error) return failure(error);
  refresh();
  return { ok: true, message: "Request withdrawn." };
}

export async function decideRequest(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z
    .object({
      stepId: z.uuid(),
      lock,
      decision: z.enum(["approve", "return", "reject"]),
      comment: z.string().trim().max(1000),
      items: z.array(
        z.object({ id: z.uuid(), approved_minor: z.number("Check the amounts.").int().min(0) }),
      ),
    })
    .refine((v) => v.decision === "approve" || v.comment.length >= 5, {
      path: ["comment"],
      message: "Give a reason of at least 5 characters.",
    })
    .refine((v) => !v.items.length || v.comment.length >= 5, {
      path: ["comment"],
      message: "Say why you reduced the amount.",
    })
    .safeParse({ ...Object.fromEntries(form), items: readJson(form.get("items")) });
  if (!input.success) return invalid(input.error);
  const v = input.data;
  const { error } = await (
    await createClient()
  ).rpc("decide_request", {
    p_step: v.stepId,
    p_lock: v.lock,
    p_action: v.decision,
    p_comment: v.comment,
    p_items: v.items,
  });
  // Also refresh on failure, to show what changed when someone else acted first.
  refresh();
  if (error) return failure(error);
  deliverSoon();
  return {
    ok: true,
    message: { approve: "Approved.", return: "Returned to the requester.", reject: "Rejected." }[
      v.decision
    ],
  };
}

/** Approves each chosen request in full, as if opened and approved one by one. */
export async function approveRequests(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z
    .object({
      orgId: z.uuid(),
      ids: z.array(z.uuid()).min(1, "Choose at least one request.").max(100),
      comment: z.string().trim().max(1000),
    })
    .safeParse({
      orgId: form.get("orgId"),
      ids: form.getAll("ids"),
      comment: form.get("comment") ?? "",
    });
  if (!input.success) return invalid(input.error);
  const { data, error } = await (
    await createClient()
  ).rpc("approve_requests", {
    p_org: input.data.orgId,
    p_ids: input.data.ids,
    p_comment: input.data.comment,
  });
  refresh();
  if (error) return failure(error);
  deliverSoon();
  const { approved, skipped } = z.object({ approved: z.number(), skipped: z.number() }).parse(data);
  const count = (n: number) => (n === 1 ? "1 request" : `${n} requests`);
  const left = skipped
    ? ` ${count(skipped)} couldn't be approved: your own, or already decided by someone else.`
    : "";
  if (!approved) return { ok: false, message: `Nothing was approved.${left}` };
  return { ok: true, message: `${count(approved)} approved.${left}` };
}

export async function sendRequestMessage(_: ActionState, form: FormData): Promise<ActionState> {
  const input = messageInput.extend({ id: z.uuid() }).safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const question = input.data.question === "on";
  const { error } = await (
    await createClient()
  ).rpc("send_request_message", {
    p_id: input.data.id,
    p_body: input.data.body,
    p_question: question,
  });
  if (error) return failure(error);
  deliverSoon();
  refresh();
  return { ok: true, message: question ? "Question sent." : "Message sent." };
}

const fileInput = uploadInput.extend({
  requestId: z.uuid(),
  field: z.string().max(40).nullable(),
});

export async function startUpload(input: z.input<typeof fileInput>): Promise<UploadStart> {
  const parsed = fileInput.safeParse(input);
  if (!parsed.success) return badFile;
  const v = parsed.data;
  return uploadLink(
    await (
      await createClient()
    ).rpc("start_attachment", {
      p_request: v.requestId,
      p_field: v.field as string,
      p_name: v.name,
      p_mime: v.type,
      p_size: v.size,
    }),
  );
}

export async function handOverItem(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z
    .object({ id: z.uuid(), lock, note: z.string().trim().max(500) })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const { error } = await (
    await createClient()
  ).rpc("hand_over_item", {
    p_id: input.data.id,
    p_lock: input.data.lock,
    p_note: input.data.note,
  });
  if (error) return failure(error);
  deliverSoon();
  refresh();
  return { ok: true, message: "Marked as delivered." };
}

/** The approver has sent the released money to the requester. */
export async function disburseRequest(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z
    .object({ id: z.uuid(), lock, note: z.string().trim().max(500) })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const { error } = await (
    await createClient()
  ).rpc("disburse_request", {
    p_id: input.data.id,
    p_lock: input.data.lock,
    p_note: input.data.note,
  });
  if (error) return failure(error);
  deliverSoon();
  refresh();
  return { ok: true, message: "Marked as disbursed. The requester is asked to confirm." };
}

export async function confirmItem(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z.object({ id: z.uuid(), lock }).safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const { error } = await (
    await createClient()
  ).rpc("confirm_item", { p_id: input.data.id, p_lock: input.data.lock });
  if (error) return failure(error);
  refresh();
  return { ok: true, message: "Thanks. It's marked as received." };
}

/** The requester nudges whoever the request is waiting for. Allowed once a day. */
export async function sendReminder(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z.object({ id: z.uuid() }).safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const { data, error } = await (
    await createClient()
  ).rpc("send_request_reminder", { p_id: input.data.id });
  refresh();
  if (error) return failure(error);
  deliverSoon();
  return {
    ok: true,
    message: data === 1 ? "Reminder sent to 1 person." : `Reminder sent to ${data} people.`,
  };
}

/** The requester takes a request waiting for approval back to change it. Why goes in the conversation. */
export async function changeRequest(_: ActionState, form: FormData): Promise<ActionState> {
  const input = target.extend({ lock, reason }).safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const { error } = await (
    await createClient()
  ).rpc("change_request", {
    p_id: input.data.id,
    p_lock: input.data.lock,
    p_reason: input.data.reason,
  });
  refresh();
  if (error) return failure(error);
  deliverSoon();
  return redirectWith(
    `/o/${input.data.slug}/requests/${input.data.id}/edit`,
    "Make your changes, then send it again.",
  );
}

/** An approver agrees to a change after money was given. */
/** An approver says how urgent it really is. */
export async function setPriority(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z
    .object({
      id: z.uuid(),
      lock,
      priority,
      reason: z
        .string()
        .trim()
        .min(5, "Give a reason of at least 5 characters.")
        .max(PRIORITY_REASON_MAX),
    })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const { error } = await (
    await createClient()
  ).rpc("set_request_priority", {
    p_id: input.data.id,
    p_lock: input.data.lock,
    p_priority: input.data.priority,
    p_reason: input.data.reason,
  });
  refresh();
  if (error) return failure(error);
  deliverSoon();
  return { ok: true, message: "Priority changed." };
}

export async function reopenRequest(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z.object({ id: z.uuid(), lock, note: reason }).safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const { error } = await (
    await createClient()
  ).rpc("reopen_request", {
    p_id: input.data.id,
    p_lock: input.data.lock,
    p_note: input.data.note,
  });
  refresh();
  if (error) return failure(error);
  deliverSoon();
  return { ok: true, message: "Sent back to be changed." };
}

export async function requestRefund(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z.object({ id: z.uuid(), lock, reason }).safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const { error } = await (
    await createClient()
  ).rpc("request_refund", {
    p_id: input.data.id,
    p_lock: input.data.lock,
    p_reason: input.data.reason,
  });
  refresh();
  if (error) return failure(error);
  deliverSoon();
  return { ok: true, message: "Refund asked for. We'll tell you when it's approved." };
}

export async function decideRefund(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z
    .object({
      id: z.uuid(),
      lock,
      decision: z.enum(["approve", "decline"]),
      note: z.string().trim().max(1000).default(""),
    })
    .refine((v) => v.decision === "approve" || v.note.length >= 5, {
      path: ["note"],
      message: "Give a reason of at least 5 characters.",
    })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const v = input.data;
  const { error } = await (
    await createClient()
  ).rpc("decide_refund", {
    p_id: v.id,
    p_lock: v.lock,
    p_approve: v.decision === "approve",
    p_note: v.note,
  });
  refresh();
  if (error) return failure(error);
  deliverSoon();
  return { ok: true, message: v.decision === "approve" ? "Refund approved." : "Refund declined." };
}

export async function markRefundMade(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z
    .object({
      id: z.uuid(),
      lock,
      paidOn: z.iso.date("Choose the date you sent it."),
      reference: z.string().trim().max(200),
    })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const { error } = await (
    await createClient()
  ).rpc("mark_refund_made", {
    p_id: input.data.id,
    p_lock: input.data.lock,
    p_paid_on: input.data.paidOn,
    p_reference: input.data.reference,
  });
  refresh();
  if (error) return failure(error);
  deliverSoon();
  return { ok: true, message: "Marked as sent. We'll tell you when it's confirmed." };
}

export async function confirmRefund(_: ActionState, form: FormData): Promise<ActionState> {
  const input = z.object({ id: z.uuid(), lock }).safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const { error } = await (
    await createClient()
  ).rpc("confirm_refund", { p_id: input.data.id, p_lock: input.data.lock });
  refresh();
  if (error) return failure(error);
  deliverSoon();
  return { ok: true, message: "Refund confirmed. The request is closed." };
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
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (form.get("kind") === "budget") {
    const sheet = await readBudgetSheet(bytes);
    if (!sheet.ok) return sheet;
    const options = await getRequestOptions(org.data);
    const unit = options.departments.find((d) => d.in_budget && d.id === form.get("departmentId"));
    if (!unit) return { ok: false, message: "Choose which unit this budget is for." };
    return { ok: true, rows: checkBudgetRows(sheet.rows, unit) };
  }
  const sheet = await readSheet(bytes);
  if (!sheet.ok) return sheet;
  const [options, details] = await Promise.all([
    getRequestOptions(org.data),
    getOrganisation(org.data),
  ]);
  if (!options.departments.length)
    return { ok: false, message: "Ask an admin to add you to a department first." };
  return { ok: true, rows: checkRows(sheet.rows, options, todayIn(details.timezone)) };
}

const importRow = z.object({
  title: z.string().trim().min(2).max(120),
  purpose: z.string().trim().min(2).max(2000),
  department: z.object({ id: z.uuid() }),
  provision,
  quantity: z.number().positive().max(100_000),
  unitPriceMinor: z.number().int().min(0).max(100_000_000_000),
  neededBy: z.union([z.iso.date(), z.literal("")]),
  supplier: z.string().trim().max(120),
  priority,
  priorityReason: z.string().trim().max(PRIORITY_REASON_MAX),
});

const importJob = z.object({
  title: z.string().trim().min(2).max(120),
  purpose: z.string().trim().min(2).max(2000),
});

/**
 * Sends every checked row for approval at once. All are sent, or none. With a job, the rows are
 * the items of one request with that name.
 */
export async function sendImport(
  orgId: string,
  rows: ImportRow[],
  /** Only for a budget upload: the month it is for. Anything else is ordinary requests. */
  budgetMonth: string | null,
  job?: { title: string; purpose: string },
): Promise<{ ok: true; count: number } | { ok: false; message: string }> {
  const parsed = z
    .object({
      orgId: z.uuid(),
      rows: z.array(importRow).min(1).max(IMPORT_LIMIT),
      budgetMonth: z.iso.date().nullable(),
      job: importJob.optional(),
    })
    .safeParse({ orgId, rows, budgetMonth, job });
  if (!parsed.success)
    return {
      ok: false,
      message: job
        ? "Say what the job is and why it's needed."
        : "Some rows couldn't be read. Upload the sheet again.",
    };
  const { data, error } = await (
    await createClient()
  ).rpc("import_requests", {
    p_org: parsed.data.orgId,
    p_rows: parsed.data.rows.map((r) => ({
      title: r.title,
      purpose: r.purpose,
      department: r.department.id,
      provision: r.provision,
      quantity: String(r.quantity),
      unit_price_minor: String(r.unitPriceMinor),
      needed_by: r.neededBy,
      supplier: r.supplier,
      priority: r.priority,
      priority_reason: r.priorityReason,
      budget_month: parsed.data.budgetMonth ?? "",
    })),
    p_job: parsed.data.job,
    p_budget: parsed.data.budgetMonth !== null && !parsed.data.job,
  });
  if (error) return { ok: false, message: failure(error).message! };
  deliverSoon();
  refresh();
  return { ok: true, count: z.object({ count: z.number() }).parse(data).count };
}
