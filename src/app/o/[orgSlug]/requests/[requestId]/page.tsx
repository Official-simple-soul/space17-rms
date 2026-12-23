import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { buttonStyles } from "@/components/ui/button";
import { Card, Notice, PageHeader } from "@/components/ui/surface";
import { ExpenseStatusBadge } from "@/features/expenses/components/expense-badges";
import { listRequestExpenses } from "@/features/expenses/repository";
import { MarkRead } from "@/features/notifications/components/mark-read";
import { getOrganisation } from "@/features/organisations/repository";
import { BankDetails, PaymentsCard } from "@/features/payments/components/payments-card";
import {
  DecisionPanel,
  DeleteDraft,
  WithdrawButton,
  ConfirmItemForm,
  DisburseForm,
  HandOverForm,
  ReminderButton,
  ChangeRequestButton,
  PriorityButton,
  ReopenButton,
  RefundButton,
  RefundDecision,
  RefundMadeForm,
  ConfirmRefundForm,
} from "@/features/requests/components/request-actions";
import {
  ApprovalSteps,
  RequestDetails,
  Timeline,
} from "@/features/requests/components/request-details";
import { PriorityBadge } from "@/features/requests/components/priority-badge";
import { StatusBadge } from "@/features/requests/components/status-badge";
import { getMyWork, getRequest } from "@/features/requests/repository";
import { Chat } from "@/components/ui/chat";
import { sendRequestMessage } from "@/features/requests/actions";
import { getOrganisationContext } from "@/lib/auth/session";
import { formatDate, formatDateTime, formatMoney, todayIn } from "@/lib/format";

const REASON = {
  returned: "returned this",
  rejected: "rejected this",
  edited: "took this back to change it",
  reopened: "agreed to a change",
  refund_declined: "declined the refund",
} as const;
const REFUND_TITLE = {
  refund_requested: "Refund waiting for approval",
  refund_approved: "Send the money back",
  refund_made: "Refund sent",
  refunded: "Money given back",
} as const;

const WAITING = {
  approval: "approval",
  payment: "funds to be released",
  review: "the approver to answer a question",
  disbursement: "the approver to send the money",
  items: "the item to be delivered",
};

export const metadata: Metadata = { title: "Request" };

export default async function RequestPage({
  params,
}: PageProps<"/o/[orgSlug]/requests/[requestId]">) {
  const { orgSlug, requestId } = await params;
  const { organisation, can } = await getOrganisationContext(orgSlug);
  const [details, request, work] = await Promise.all([
    getOrganisation(organisation.id),
    getRequest(organisation.id, requestId),
    getMyWork(organisation.id),
  ]);
  if (!request) notFound();
  const base = `/o/${orgSlug}/requests`;
  const expenses = await listRequestExpenses(request.id);
  // Only money that reached the requester is accounted for with expenses.
  const spendable =
    request.is_requester &&
    request.provision === "money" &&
    can("expenses.create") &&
    ["part_paid", "paid", "received"].includes(request.status);
  const editable =
    request.is_requester && (request.status === "draft" || request.status === "returned");
  // Once money was given it has to be given back instead.
  const withdrawable =
    request.is_requester &&
    request.paid_minor === 0 &&
    (request.status === "pending" || request.status === "returned");
  const reminder = request.reminder;
  const canRemind = reminder?.can_send ?? false;
  const lastReason = request.events.find((e) => e.type in REASON);
  const review =
    request.status === "needs_review"
      ? request.events.find((e) => e.type === "needs_review")
      : undefined;
  // While it needs review, an approver returns it from the review card instead.
  const reopenForChange = request.can_reopen && request.status !== "needs_review";
  const refundStage =
    request.status in REFUND_TITLE ? (request.status as keyof typeof REFUND_TITLE) : null;
  const today = todayIn(details.timezone);
  return (
    <>
      {work.unread > 0 && <MarkRead orgId={organisation.id} subjectId={request.id} />}
      <Link href={base} className="text-muted mb-4 inline-block text-sm font-medium">
        ← Requests
      </Link>
      <PageHeader
        title={request.title || "Untitled request"}
        description={
          request.number
            ? `${request.number} · Submitted ${formatDate(request.submitted_at!)}`
            : "Not submitted yet"
        }
        action={
          <div className="flex flex-wrap gap-2">
            <PriorityBadge priority={request.priority} />
            <StatusBadge status={request.status} provision={request.provision ?? undefined} />
          </div>
        }
      />
      {request.is_requester && request.chat.status === "open" && (
        <div className="mb-6">
          <Notice tone="alert">
            {request.chat.messages.findLast((m) => m.question)?.author ?? "Someone"} asked you a
            question.{" "}
            <a href="#conversation" className="font-medium underline">
              Answer it
            </a>
          </Notice>
        </div>
      )}
      {review && (
        <div className="mb-6">
          <Notice tone="alert">
            {review.actor} marked this as needing review: {review.body}{" "}
            <a href="#conversation" className="font-medium underline">
              {request.can_reopen ? "Answer in the conversation" : "See the conversation"}
            </a>
          </Notice>
        </div>
      )}
      {lastReason && (request.status === "returned" || request.status === "rejected") && (
        <div className="mb-6">
          <Notice tone="alert">
            {lastReason.actor} {REASON[lastReason.type as keyof typeof REASON]}: {lastReason.body}
          </Notice>
        </div>
      )}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          <RequestDetails request={request} filesBase={`/o/${orgSlug}/files`} />
          {request.status !== "draft" && (
            <Card id="conversation" className="scroll-mt-6 p-6">
              <h2 className="font-semibold">Conversation</h2>
              <p className="text-muted mt-1 mb-5 text-sm">
                Questions and answers about this request. Everyone who can see it can read them.
              </p>
              <Chat
                messages={request.chat.messages}
                send={sendRequestMessage}
                fields={{ id: request.id }}
                canSend={request.can_message}
                askLabel={request.can_ask ? `Ask ${request.requester} to answer this` : undefined}
                empty="No messages yet."
                placeholder={
                  request.is_requester ? "Write a message" : `Write to ${request.requester}`
                }
              />
            </Card>
          )}
          {request.status !== "draft" && (
            <Card className="p-6">
              <h2 className="mb-4 font-semibold">Activity</h2>
              <Timeline
                events={request.events.filter((e) => e.type !== "commented")}
                currency={request.currency}
              />
            </Card>
          )}
        </div>
        <div className="order-first space-y-6 lg:sticky lg:top-6 lg:order-none">
          {request.my_step && (
            <Card className="space-y-4 p-6">
              <h2 className="font-semibold">Your decision</h2>
              <DecisionPanel request={request} stepId={request.my_step} />
            </Card>
          )}
          {request.is_requester && request.status === "pending" && (
            <Notice>
              You can&apos;t approve your own request. We&apos;ll tell you when it&apos;s decided.
            </Notice>
          )}
          {reminder && (
            <Card className="space-y-3 p-6">
              <div>
                <h2 className="font-semibold">Waiting for {WAITING[reminder.waiting_for]}</h2>
                <p className="text-muted mt-1 text-sm">
                  {canRemind
                    ? "Taking a while? Send a reminder by email to the people who need to act."
                    : `If nothing happens, you can send a reminder from ${formatDateTime(reminder.next_at, details.timezone)}.`}
                  {reminder.last_at &&
                    ` Last reminder sent ${formatDateTime(reminder.last_at, details.timezone)}.`}
                </p>
              </div>
              {canRemind && <ReminderButton id={request.id} />}
            </Card>
          )}
          {request.can_reopen && request.status === "needs_review" && (
            <Card className="space-y-4 p-6">
              <div>
                <h2 className="font-semibold">Finance needs a review</h2>
                <p className="text-muted mt-1 text-sm">
                  Answer the question in the conversation. Finance releases the funds once
                  they&apos;re satisfied. If {request.requester} needs to change the request, return
                  it to them.
                </p>
              </div>
              <ReopenButton request={request} />
            </Card>
          )}
          {(refundStage || reopenForChange || request.can_refund) && (
            <div data-testid="refund-card">
              <Card className="space-y-4 p-6">
                <div>
                  <h2 className="font-semibold">
                    {refundStage ? REFUND_TITLE[refundStage] : "Did the cost change?"}
                  </h2>
                  <p className="text-muted mt-1 text-sm">
                    {refundStage === "refund_requested" &&
                      (request.can_decide_refund
                        ? `${request.requester} wants to give back ${formatMoney(request.refund?.amount_minor ?? 0, request.currency)}. Check the reason in the activity.`
                        : `Asked to give back ${formatMoney(request.refund?.amount_minor ?? 0, request.currency)}. Waiting for the approver.`)}
                    {refundStage === "refund_approved" &&
                      (request.can_mark_refund
                        ? `Send ${formatMoney(request.refund?.amount_minor ?? 0, request.currency)} back to the organisation's account, then mark it as sent.`
                        : `Waiting for ${request.requester} to send back ${formatMoney(request.refund?.amount_minor ?? 0, request.currency)}.`)}
                    {(refundStage === "refund_made" || refundStage === "refunded") &&
                      `${formatMoney(request.refund?.amount_minor ?? 0, request.currency)} sent back${request.refund?.paid_on ? ` on ${formatDate(request.refund.paid_on)}` : ""}${request.refund?.reference ? `, reference ${request.refund.reference}` : ""}.`}
                    {refundStage === "refund_made" &&
                      (request.can_confirm_refund
                        ? " Check it arrived, then confirm."
                        : " Waiting for it to be confirmed.")}
                    {!refundStage &&
                      (reopenForChange
                        ? `If you and ${request.requester} agree on a new amount, let them change the request. It goes for approval again.`
                        : request.status === "paid" || request.status === "part_paid"
                          ? "Don't confirm the payment. Talk to the approver in the conversation. If they agree to a change, they'll send it back for you to edit. If not, give the money back."
                          : `You were given ${formatMoney(request.paid_minor, request.currency)}. If this isn't going ahead, give it back.`)}
                  </p>
                </div>
                {request.can_decide_refund && <RefundDecision request={request} />}
                {request.can_mark_refund && <RefundMadeForm request={request} today={today} />}
                {request.can_confirm_refund && <ConfirmRefundForm request={request} />}
                {(reopenForChange || request.can_refund) && (
                  <div className="flex flex-wrap gap-2">
                    {reopenForChange && <ReopenButton request={request} />}
                    {request.can_refund && <RefundButton request={request} />}
                  </div>
                )}
              </Card>
            </div>
          )}
          {request.already_decided && (
            <Notice>You&apos;ve approved this step. It&apos;s waiting for someone else.</Notice>
          )}
          {request.can_confirm_item && (
            <Card className="space-y-4 p-6">
              <div>
                <h2 className="font-semibold">Have you got it?</h2>
                <p className="text-muted mt-1 text-sm">
                  {request.handover?.by} delivered this
                  {request.handover?.at && ` on ${formatDate(request.handover.at)}`}.
                  {request.handover?.note && ` ${request.handover.note}`}
                </p>
              </div>
              <ConfirmItemForm request={request} />
            </Card>
          )}
          {request.can_disburse && (
            <Card className="space-y-4 p-6">
              <div>
                <h2 className="font-semibold">Send the money</h2>
                <p className="text-muted mt-1 text-sm">
                  Finance released {formatMoney(request.paid_minor, request.currency)} to you for
                  this. Send it to {request.requester}, then mark it as disbursed.
                </p>
              </div>
              <BankDetails request={request} />
              <DisburseForm request={request} />
            </Card>
          )}
          {request.disbursement && !request.can_disburse && request.provision === "money" && (
            <Card className="space-y-1 p-6 text-sm">
              <h2 className="mb-2 font-semibold">Disbursed</h2>
              <p>
                By {request.disbursement.by} on {formatDate(request.disbursement.at)}
                {request.disbursement.note && `: ${request.disbursement.note}`}
              </p>
              {["paid", "part_paid"].includes(request.status) && (
                <p className="text-muted">
                  {request.is_requester
                    ? "Confirm below once you've received it."
                    : `Waiting for ${request.requester} to confirm.`}
                </p>
              )}
              {["received", "accounted", "closed"].includes(request.status) && (
                <p className="text-muted">{request.requester} confirmed receiving it.</p>
              )}
            </Card>
          )}
          {request.can_hand_over && (
            <Card className="space-y-4 p-6">
              <div>
                <h2 className="font-semibold">Deliver it</h2>
                <p className="text-muted mt-1 text-sm">
                  Funds are released. Buy the item, or give {request.requester} one you already
                  have, then mark it as delivered. If you buy it, add the purchase as an expense
                  with the receipt so it&apos;s in the monthly report.
                </p>
              </div>
              {can("expenses.create") && (
                <Link
                  href={`/o/${orgSlug}/expenses/new?request=${request.id}`}
                  className={buttonStyles({ variant: "outline", className: "w-full" })}
                >
                  Add the purchase as an expense
                </Link>
              )}
              <HandOverForm request={request} />
            </Card>
          )}
          {request.handover && !request.can_confirm_item && (
            <Card className="space-y-1 p-6 text-sm">
              <h2 className="mb-2 font-semibold">Delivered</h2>
              <p>
                By {request.handover.by} on {formatDate(request.handover.at)}
                {request.handover.note && `: ${request.handover.note}`}
              </p>
              <p className="text-muted">
                {request.handover.received_at
                  ? `${request.requester} confirmed receiving it on ${formatDate(request.handover.received_at)}.`
                  : `Waiting for ${request.requester} to confirm.`}
              </p>
            </Card>
          )}
          {request.needs_bank && (
            <Notice>
              <Link href={`/o/${orgSlug}/bank-details`} className="font-medium underline">
                Add your bank details
              </Link>{" "}
              so you can be paid.
            </Notice>
          )}
          <PaymentsCard request={request} filesBase={`/o/${orgSlug}/files`} today={today} />
          {(spendable || expenses.length > 0) && (
            <Card className="space-y-4 p-6">
              <h2 className="font-semibold">Expenses</h2>
              {expenses.length > 0 && (
                <ul className="space-y-3 text-sm">
                  {expenses.map((e) => (
                    <li key={e.id} className="flex items-start justify-between gap-3">
                      <Link href={`/o/${orgSlug}/expenses/${e.id}`} className="hover:underline">
                        {e.description || "Untitled expense"}
                        <span className="text-muted block text-xs tabular-nums">
                          {formatMoney(e.total_minor, request.currency)}
                        </span>
                      </Link>
                      <ExpenseStatusBadge status={e.status} />
                    </li>
                  ))}
                </ul>
              )}
              {spendable && (
                <Link
                  href={`/o/${orgSlug}/expenses/new?request=${request.id}`}
                  className={buttonStyles({ variant: "outline", size: "sm" })}
                >
                  Add expense
                </Link>
              )}
            </Card>
          )}
          {request.steps.length > 0 && (
            <Card className="space-y-5 p-6">
              <h2 className="font-semibold">Approval</h2>
              <ApprovalSteps steps={request.steps} />
            </Card>
          )}
          {(editable || withdrawable || request.can_change || request.can_set_priority) && (
            <div className="flex flex-wrap gap-2">
              {request.can_set_priority && <PriorityButton request={request} />}
              {request.can_change && <ChangeRequestButton request={request} slug={orgSlug} />}
              {editable && (
                <Link
                  href={`${base}/${request.id}/edit`}
                  className={buttonStyles({ variant: "primary" })}
                >
                  {request.status === "draft" ? "Continue" : "Edit and resubmit"}
                </Link>
              )}
              {withdrawable && (
                <WithdrawButton id={request.id} slug={orgSlug} lock={request.lock_version} />
              )}
              {request.status === "draft" && <DeleteDraft id={request.id} slug={orgSlug} />}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
