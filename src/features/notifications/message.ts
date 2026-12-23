import { PRIORITIES, type Priority } from "@/features/requests/schema";
import type { NotificationPayload } from "./schema";

export function notificationMessage(type: string, p: NotificationPayload): string {
  const item = [p.number, p.title].filter(Boolean).join(" ");
  const actor = p.actor ?? "Someone";
  const urgent = p.urgent ? "Urgent: " : "";
  switch (type) {
    case "approval_needed":
      return `${urgent}${p.requester ?? "Someone"} needs your approval: ${item}`;
    case "request_reminder":
      return `${urgent}Reminder from ${p.requester ?? "Someone"}: ${item} is waiting for your ${
        p.waiting_for === "payment"
          ? "funds release"
          : p.waiting_for === "review"
            ? "review"
            : p.waiting_for === "disbursement"
              ? "disbursement"
              : p.waiting_for === "items"
                ? "delivery"
                : "approval"
      }`;
    case "funds_released":
      return `${urgent}${actor} released the funds for ${item}. Send the money or deliver the item, then mark it done.`;
    case "request_disbursed":
      return `${actor} sent you the money for ${item}. Confirm when you receive it.`;
    case "request_needs_review":
      return `${urgent}${actor} needs a review of ${item} before releasing the funds. See the question.`;
    case "request_changing":
      return `${actor} took back ${item} to change it. It will come back for approval.`;
    case "request_reopened":
      return `${actor} agreed to a change to ${item}. Edit it and send it again.`;
    case "refund_requested":
      return `${actor} asked to give back the money for ${item}. Approve or decline it.`;
    case "refund_approved":
      return `${actor} approved giving back the money for ${item}. Send it, then mark it as sent.`;
    case "refund_declined":
      return `${actor} declined the refund for ${item}`;
    case "refund_made":
      return `${actor} sent back the money for ${item}. Confirm when it arrives.`;
    case "refund_confirmed":
      return `${actor} confirmed the refund for ${item} arrived`;
    case "requests_imported":
      return `${p.requester ?? "Someone"} sent ${p.title ?? "several requests"} for your approval${
        p.urgent_count ? `, ${p.urgent_count} urgent` : ""
      }`;
    case "request_priority":
      return `${actor} changed the priority of ${item} to ${
        PRIORITIES[p.priority as Priority]?.label ?? "another level"
      }`;
    case "request_approved":
      return `Your request was approved: ${item}`;
    case "request_returned":
      return `${actor} returned your request: ${item}`;
    case "request_rejected":
      return `${actor} rejected your request: ${item}`;
    case "request_comment":
      return `${actor} sent a message about ${item}`;
    case "item_handed_over":
      return `${actor} delivered ${item} to you. Tap to confirm you've got it.`;
    case "item_received":
      return `${actor} confirmed receiving ${item}`;
    case "repayment_recorded":
      return `${actor} recorded paying you back for ${item}. Confirm when you receive it.`;
    case "repayment_voided":
      return `${actor} voided a repayment for ${item}`;
    case "repayment_confirmed":
      return `${actor} confirmed being paid back for ${item}`;
    case "receipt_issued":
      return `${actor} issued a Cash Purchase Receipt for ${item}`;
    case "receipt_voided":
      return `${actor} voided the Cash Purchase Receipt for ${item}`;
    case "period_closed":
      return `${actor} closed ${p.title ?? "a month"}. Its reports can no longer change.`;
    case "adjustment_proposed":
      return `${actor} proposed a correction to ${item}. It needs someone else to approve it.`;
    case "adjustment_approved":
      return `${actor} approved your correction to ${item}`;
    case "adjustment_rejected":
      return `${actor} rejected your correction to ${item}`;
    case "request_question":
      return `${actor} asked you a question about ${item}`;
    case "report_approved":
      return `${actor} approved the expense report: ${item}`;
    case "report_returned":
      return `${actor} returned the expense report: ${item}`;
    case "line_question":
      return `${actor} asked about "${p.line ?? "an expense"}" in ${item}`;
    case "line_answered":
      return `${actor} answered about "${p.line ?? "an expense"}" in ${item}`;
    case "payment_recorded":
      return `A payment was recorded for ${item}. Confirm when you receive it.`;
    case "payment_voided":
      return `${actor} voided a payment for ${item}`;
    case "payment_confirmed":
      return `${actor} confirmed receiving a payment for ${item}`;
    case "bank_details_changed":
      return "Your bank details were changed. If this wasn't you, tell your admin now.";
    case "join_request":
      return `${p.requester ?? "Someone"} asked to join your organisation`;
    case "expense_submitted":
      return `${p.requester ?? "Someone"} submitted an expense: ${item}`;
    case "expense_returned":
      return `${actor} returned your expense: ${item}`;
    case "expense_rejected":
      return `${actor} rejected your expense: ${item}`;
    case "report_submitted":
      return `${actor} submitted an expense report: ${item}`;
    case "report_due_soon":
      return `Expense report due soon: ${item}`;
    case "report_due_today":
      return `Expense report due today: ${item}`;
    case "report_late":
      return `Expense report is late: ${item}`;
    default:
      return item || "You have a new notification.";
  }
}

type Subject = { request_id: string | null; expense_id: string | null; report_id: string | null };

export function notificationPath(base: string, type: string, subject: Subject): string {
  if (subject.request_id)
    return `${base}/requests/${subject.request_id}${["request_question", "request_comment", "request_needs_review"].includes(type) ? "#conversation" : ""}`;
  if (subject.expense_id) return `${base}/expenses/${subject.expense_id}`;
  if (subject.report_id) return `${base}/reports/${subject.report_id}`;
  if (type.startsWith("report_")) return `${base}/reports`;
  if (type === "requests_imported") return `${base}/requests?tab=all&status=pending`;
  if (type === "bank_details_changed") return `${base}/bank-details`;
  if (type === "join_request") return `${base}/members?tab=requests`;
  return `${base}/notifications`;
}
