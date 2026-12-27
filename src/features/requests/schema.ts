import { z } from "zod";
import { attachment } from "@/features/files/schema";
import { thread } from "@/features/conversations/schema";
import { paymentMethod } from "@/features/payments/schema";

export const STATUSES = {
  draft: "Draft",
  pending: "Pending approval",
  returned: "Returned",
  rejected: "Rejected",
  approved: "Approved",
  needs_review: "Needs review",
  funds_released: "Funds released",
  part_paid: "Partly released",
  paid: "Disbursed",
  received: "Received",
  accounted: "Accounted for",
  closed: "Closed",
  cancelled: "Withdrawn",
  handed_over: "Delivered",
  refund_requested: "Refund asked for",
  refund_approved: "Refund approved",
  refund_made: "Refund sent",
  refunded: "Refunded",
} as const;
export type RequestStatus = keyof typeof STATUSES;
export const requestStatus = z.enum(Object.keys(STATUSES) as [RequestStatus, ...RequestStatus[]]);

/** How a request is met: money for the requester, or the item provided by the organisation. */
export const PROVISIONS = {
  provide: {
    label: "Provide it for me",
    hint: "We give you one we have, or buy it and hand it to you.",
  },
  money: { label: "Give me the money", hint: "You buy it and bring back the receipt." },
} as const;
export type Provision = keyof typeof PROVISIONS;
export const provision = z.enum(["money", "provide"]);

/** How urgent a request is. It changes the order people see, never who has to approve. */
export const PRIORITIES = {
  urgent: { label: "Urgent", hint: "Something stops, or someone is at risk, if this waits." },
  normal: { label: "Normal", hint: "Needed this month." },
} as const;
export type Priority = keyof typeof PRIORITIES;
export const priority = z.enum(["urgent", "normal"]);
export const PRIORITY_REASON_MAX = 300;

/** Statuses in words. A delivered item is closed once the requester confirms it. */
export function statusLabel(status: RequestStatus, how: Provision = "money"): string {
  if (how === "provide" && status === "closed") return "Received";
  return STATUSES[status];
}

const named = z.object({ id: z.uuid(), name: z.string() });

export const requestDetail = z.object({
  id: z.uuid(),
  org_id: z.uuid(),
  number: z.string().nullable(),
  title: z.string(),
  purpose: z.string(),
  status: requestStatus,
  total_minor: z.number(),
  approved_minor: z.number().nullable(),
  needed_by: z.string().nullable(),
  submitted_at: z.string().nullable(),
  created_at: z.string(),
  lock_version: z.number(),
  currency: z.string(),
  department: named.nullable(),
  requester: z.string(),
  supplier: z.string(),
  provision: provision.nullable(),
  handover: z
    .object({
      by: z.string(),
      at: z.string(),
      note: z.string().nullable(),
      received_at: z.string().nullable(),
    })
    .nullable(),
  can_hand_over: z.boolean(),
  can_confirm_item: z.boolean(),
  items: z.array(
    z.object({
      id: z.uuid(),
      description: z.string(),
      quantity: z.number(),
      unit_price_minor: z.number(),
      line_total_minor: z.number(),
      approved_minor: z.number().nullable(),
    }),
  ),
  attachments: z.array(attachment),
  steps: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      status: z.enum(["waiting", "active", "approved", "returned", "rejected", "cancelled"]),
      who: z.string().nullable(),
      required: z.number(),
      approved: z.number(),
      people: z.array(z.string()),
    }),
  ),
  events: z.array(
    z.object({
      id: z.number(),
      type: z.enum([
        "submitted",
        "approved",
        "returned",
        "rejected",
        "withdrawn",
        "reassigned",
        "commented",
        "paid",
        "payment_voided",
        "payment_confirmed",
        "handed_over",
        "item_received",
        "reminded",
        "edited",
        "reopened",
        "refund_requested",
        "refund_approved",
        "refund_declined",
        "refund_made",
        "refund_confirmed",
        "priority_urgent",
        "priority_normal",
        "funds_released",
        "disbursed",
        "needs_review",
      ]),
      actor: z.string(),
      step: z.string().nullable(),
      body: z.string().nullable(),
      amount_minor: z.number().nullable(),
      at: z.string(),
    }),
  ),
  is_requester: z.boolean(),
  my_step: z.uuid().nullable(),
  active_step: z.uuid().nullable(),
  can_comment: z.boolean(),
  already_decided: z.boolean(),
  paid_minor: z.number(),
  payments: z.array(
    z.object({
      id: z.uuid(),
      number: z.string(),
      payee: z.string(),
      amount_minor: z.number(),
      paid_on: z.string(),
      method: paymentMethod,
      reference: z.string().nullable(),
      note: z.string().nullable(),
      status: z.enum(["recorded", "voided"]),
      recorded_by: z.string(),
      void_reason: z.string().nullable(),
      confirmed_at: z.string().nullable(),
      can_add_proof: z.boolean(),
      proofs: z.array(attachment),
    }),
  ),
  /** Finance can release the funds, and ask a question first. */
  can_release: z.boolean(),
  can_flag: z.boolean(),
  /** An approver can send the released money on to the requester. */
  can_disburse: z.boolean(),
  disbursement: z
    .object({ by: z.string(), at: z.string(), note: z.string().nullable() })
    .nullable(),
  can_void: z.boolean(),
  bank: z
    .object({
      bank_name: z.string(),
      account_name: z.string(),
      last_digits: z.string(),
      updated_at: z.string(),
    })
    .nullable(),
  needs_bank: z.boolean(),
  chat: thread,
  can_message: z.boolean(),
  can_ask: z.boolean(),
  // Only for the person who asked, while someone else has to act.
  reminder: z
    .object({
      waiting_for: z.enum(["approval", "payment", "review", "disbursement", "items"]),
      step: z.string().nullable(),
      next_at: z.string(),
      can_send: z.boolean(),
      last_at: z.string().nullable(),
    })
    .nullable()
    .optional(),
  refund: z
    .object({
      amount_minor: z.number(),
      paid_on: z.string().nullable(),
      reference: z.string().nullable(),
    })
    .nullable(),
  /** The requester can take it back to change it while it waits for approval. */
  can_change: z.boolean(),
  /** An approver can let the requester change it after money was given, or while it needs review. */
  can_reopen: z.boolean(),
  can_refund: z.boolean(),
  can_decide_refund: z.boolean(),
  can_mark_refund: z.boolean(),
  can_confirm_refund: z.boolean(),
  priority,
  priority_reason: z.string(),
  /** An approver can change how urgent it is until it is paid. */
  can_set_priority: z.boolean(),
  budget_month: z.string(),
  /** Sent through "Send monthly budget"; anything else is an ordinary request. */
  in_budget: z.boolean(),
  added_after_budget: z.boolean(),
});
export type RequestDetail = z.infer<typeof requestDetail>;

export const requestOptions = z.object({
  departments: z.array(
    named.extend({ approvers: z.array(z.string()), in_budget: z.boolean().default(true) }),
  ),
  budget: z.object({
    default_month: z.iso.date(),
    months: z.array(z.object({ month: z.iso.date(), sent: z.boolean() })),
  }),
});
export type RequestOptions = z.infer<typeof requestOptions>;

export const draftSchema = z.object({
  orgId: z.uuid(),
  id: z.uuid().nullable(),
  lock: z.number().int().nullable(),
  departmentId: z.uuid().nullable(),
  title: z.string().max(120),
  purpose: z.string().max(2000),
  neededBy: z.iso.date().nullable(),
  supplier: z.string().max(120),
  provision: provision.nullable(),
  budgetMonth: z.iso.date().nullable(),
  priority,
  priorityReason: z.string().max(PRIORITY_REASON_MAX),
  items: z
    .array(
      z.object({
        description: z.string().max(200),
        quantity: z.number().min(0).max(100_000),
        unit_price_minor: z.number().int().min(0).max(100_000_000_000),
      }),
    )
    .max(50),
});
export type Draft = z.infer<typeof draftSchema>;
