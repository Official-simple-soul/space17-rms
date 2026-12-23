"use client";

import { useState } from "react";
import { ActionForm } from "@/components/ui/action-form";
import { TextArea, TextField } from "@/components/ui/field";
import { FormDialog } from "@/components/ui/form-dialog";
import { formatMoney, parseMoney } from "@/lib/format";
import {
  changeRequest,
  confirmItem,
  confirmRefund,
  decideRefund,
  decideRequest,
  deleteDraft,
  disburseRequest,
  handOverItem,
  markRefundMade,
  reopenRequest,
  requestRefund,
  sendReminder,
  setPriority,
  withdrawRequest,
} from "../actions";
import { PRIORITY_REASON_MAX, type RequestDetail } from "../schema";

type Item = RequestDetail["items"][number];
const current = (i: Item) => i.approved_minor ?? i.line_total_minor;

function ApproveForm({
  stepId,
  lock,
  items,
  currency,
}: {
  stepId: string;
  lock: number;
  items: Item[];
  currency: string;
}) {
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const read = (i: Item) => (amounts[i.id] === undefined ? current(i) : parseMoney(amounts[i.id]));
  const reductions = items.flatMap((i) => {
    const value = read(i);
    // An unreadable amount is sent as null, which the server refuses.
    return value === current(i) ? [] : [{ id: i.id, approved_minor: value }];
  });
  const total = items.reduce((sum, i) => sum + (read(i) ?? 0), 0);
  return (
    <ActionForm action={decideRequest} submit="Approve" variant="brand" closeOnSuccess>
      {(state) => (
        <>
          <input type="hidden" name="stepId" value={stepId} />
          <input type="hidden" name="lock" value={lock} />
          <input type="hidden" name="decision" value="approve" />
          <input type="hidden" name="items" value={JSON.stringify(reductions)} />
          {items.map((i) => {
            const value = read(i);
            return (
              <TextField
                key={i.id}
                label={i.description}
                name={`amount:${i.id}`}
                inputMode="decimal"
                value={amounts[i.id] ?? (current(i) / 100).toFixed(2)}
                onChange={(e) => setAmounts((all) => ({ ...all, [i.id]: e.target.value }))}
                hint={`Up to ${formatMoney(current(i), currency)}`}
                errors={
                  value === null
                    ? ["Enter an amount, such as 12,500."]
                    : value > current(i)
                      ? [`Can't be more than ${formatMoney(current(i), currency)}.`]
                      : undefined
                }
              />
            );
          })}
          {items.length > 0 && (
            <p className="rounded-control bg-ink/[0.05] flex justify-between p-3 text-sm font-semibold">
              <span>You&apos;re approving</span>
              <span className="tabular-nums">{formatMoney(total, currency)}</span>
            </p>
          )}
          <TextArea
            label={reductions.length ? "Reason for the reduction" : "Comment (optional)"}
            name="comment"
            maxLength={1000}
            errors={state.fieldErrors?.comment ?? state.fieldErrors?.items}
          />
        </>
      )}
    </ActionForm>
  );
}

function ReasonForm({
  stepId,
  lock,
  decision,
}: {
  stepId: string;
  lock: number;
  decision: "return" | "reject";
}) {
  return (
    <ActionForm
      action={decideRequest}
      submit={decision === "return" ? "Return request" : "Reject request"}
      variant="brand"
      closeOnSuccess
    >
      {(state) => (
        <>
          <input type="hidden" name="stepId" value={stepId} />
          <input type="hidden" name="lock" value={lock} />
          <input type="hidden" name="decision" value={decision} />
          <input type="hidden" name="items" value="[]" />
          <TextArea
            label="Reason"
            name="comment"
            maxLength={1000}
            hint="The requester will see this."
            errors={state.fieldErrors?.comment}
          />
        </>
      )}
    </ActionForm>
  );
}

export function DecisionPanel({ request: r, stepId }: { request: RequestDetail; stepId: string }) {
  return (
    <div className="flex flex-wrap gap-2">
      <FormDialog
        label="Approve"
        title={`Approve ${r.number}`}
        description="You can reduce amounts, but not raise them."
        variant="brand"
      >
        <ApproveForm stepId={stepId} lock={r.lock_version} items={r.items} currency={r.currency} />
      </FormDialog>
      <FormDialog
        label="Return"
        title={`Return ${r.number}`}
        description="The requester can change it and submit again."
        variant="outline"
      >
        <ReasonForm stepId={stepId} lock={r.lock_version} decision="return" />
      </FormDialog>
      <FormDialog
        label="Reject"
        title={`Reject ${r.number}`}
        description="This ends the request."
        variant="outline"
      >
        <ReasonForm stepId={stepId} lock={r.lock_version} decision="reject" />
      </FormDialog>
    </div>
  );
}

export function WithdrawButton({ id, slug, lock }: { id: string; slug: string; lock: number }) {
  return (
    <FormDialog
      label="Withdraw"
      title="Withdraw this request"
      description="This ends the request. You can create a new one later."
      variant="outline"
    >
      <ActionForm action={withdrawRequest} submit="Withdraw request" variant="brand" closeOnSuccess>
        {(state) => (
          <>
            <input type="hidden" name="id" value={id} />
            <input type="hidden" name="slug" value={slug} />
            <input type="hidden" name="lock" value={lock} />
            <TextArea
              label="Reason"
              name="reason"
              maxLength={1000}
              errors={state.fieldErrors?.reason}
            />
          </>
        )}
      </ActionForm>
    </FormDialog>
  );
}

export function DeleteDraft({ id, slug }: { id: string; slug: string }) {
  return (
    <ActionForm
      action={deleteDraft}
      submit="Delete draft"
      variant="danger"
      className="space-y-3"
      confirm={{ title: "Delete this draft?", description: "Its files will be deleted too." }}
    >
      {() => (
        <>
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="slug" value={slug} />
        </>
      )}
    </ActionForm>
  );
}

/** For an approver, once funds are released: records that the money reached the requester. */
export function DisburseForm({ request: r }: { request: RequestDetail }) {
  const amount = formatMoney(r.paid_minor, r.currency);
  return (
    <ActionForm
      action={disburseRequest}
      submit="Mark as disbursed"
      variant="brand"
      fullWidth
      className="space-y-4"
      confirm={{
        title: `Mark ${amount} as sent to ${r.requester}?`,
        description: "They'll be asked to confirm they received it.",
      }}
    >
      {(state) => (
        <>
          <input type="hidden" name="id" value={r.id} />
          <input type="hidden" name="lock" value={r.lock_version} />
          <TextArea
            label="Note (optional)"
            name="note"
            maxLength={500}
            hint="Such as how it was sent, or a transfer reference."
            errors={state.fieldErrors?.note}
          />
        </>
      )}
    </ActionForm>
  );
}

/** For an approver, once funds are released: records that the item reached the requester. */
export function HandOverForm({ request: r }: { request: RequestDetail }) {
  return (
    <ActionForm
      action={handOverItem}
      submit="Mark as delivered"
      variant="brand"
      fullWidth
      className="space-y-4"
      confirm={{
        title: `Deliver this to ${r.requester}?`,
        description: "They'll be asked to confirm they've got it.",
      }}
    >
      {(state) => (
        <>
          <input type="hidden" name="id" value={r.id} />
          <input type="hidden" name="lock" value={r.lock_version} />
          <TextArea
            label="Note (optional)"
            name="note"
            maxLength={500}
            hint="Such as a serial number or who delivered it."
            errors={state.fieldErrors?.note}
          />
        </>
      )}
    </ActionForm>
  );
}

/** For the requester, once it has been delivered. */
export function ConfirmItemForm({ request: r }: { request: RequestDetail }) {
  return (
    <ActionForm action={confirmItem} submit="I've got it" variant="brand" fullWidth>
      {() => (
        <>
          <input type="hidden" name="id" value={r.id} />
          <input type="hidden" name="lock" value={r.lock_version} />
        </>
      )}
    </ActionForm>
  );
}

/** For the requester, when the request has waited a day: nudges whoever has to act next. */
export function ReminderButton({ id }: { id: string }) {
  return (
    <ActionForm action={sendReminder} submit="Send a reminder" variant="outline" fullWidth>
      {() => <input type="hidden" name="id" value={id} />}
    </ActionForm>
  );
}

/** While it waits for approval, the requester takes it back to change it. */
export function ChangeRequestButton({
  request: r,
  slug,
}: {
  request: RequestDetail;
  slug: string;
}) {
  return (
    <FormDialog
      label="Edit request"
      title="Change this request"
      description="It comes back to you to edit, then goes for approval again. Your reason is posted in the conversation so the approver knows what changed."
      variant="primary"
    >
      <ActionForm action={changeRequest} submit="Continue to edit" variant="brand" closeOnSuccess>
        {(state) => (
          <>
            <input type="hidden" name="id" value={r.id} />
            <input type="hidden" name="slug" value={slug} />
            <input type="hidden" name="lock" value={r.lock_version} />
            <TextArea
              label="What are you changing, and why?"
              name="reason"
              maxLength={1000}
              hint="For example: The supplier raised the price to 45,000."
              errors={state.fieldErrors?.reason}
            />
          </>
        )}
      </ActionForm>
    </FormDialog>
  );
}

/** For an approver: after money was given and the cost changed, or while finance needs it reviewed. */
export function ReopenButton({ request: r }: { request: RequestDetail }) {
  const review = r.status === "needs_review";
  return (
    <FormDialog
      label={review ? "Return to requester" : "Let them change it"}
      title={review ? "Return to the requester" : "Agree to a change"}
      description={
        review
          ? `${r.requester} can edit the request and send it for approval again.`
          : `${r.requester} can edit the request and send it for approval again. What was already paid counts towards the new amount.`
      }
      variant="outline"
    >
      <ActionForm
        action={reopenRequest}
        submit="Send back to change"
        variant="brand"
        closeOnSuccess
      >
        {(state) => (
          <>
            <input type="hidden" name="id" value={r.id} />
            <input type="hidden" name="lock" value={r.lock_version} />
            <TextArea
              label={review ? "What should they change?" : "What did you agree?"}
              name="note"
              maxLength={1000}
              hint="Posted in the conversation."
              errors={state.fieldErrors?.note}
            />
          </>
        )}
      </ActionForm>
    </FormDialog>
  );
}

/** An approver corrects how urgent it is. */
export function PriorityButton({ request: r }: { request: RequestDetail }) {
  const urgent = r.priority === "urgent";
  const label = urgent ? "Not urgent" : "Mark as urgent";
  return (
    <FormDialog
      label={label}
      title={urgent ? "Change to Normal" : "Mark as urgent"}
      description={`${r.requester} is told, and it's kept in the activity. It doesn't change who approves it.`}
      variant="outline"
    >
      <ActionForm action={setPriority} submit={label} variant="brand" closeOnSuccess>
        {(state) => (
          <>
            <input type="hidden" name="id" value={r.id} />
            <input type="hidden" name="lock" value={r.lock_version} />
            <input type="hidden" name="priority" value={urgent ? "normal" : "urgent"} />
            <TextArea
              label="Why?"
              name="reason"
              maxLength={PRIORITY_REASON_MAX}
              errors={state.fieldErrors?.reason}
            />
          </>
        )}
      </ActionForm>
    </FormDialog>
  );
}

/** The requester offers to give back the money. */
export function RefundButton({ request: r }: { request: RequestDetail }) {
  return (
    <FormDialog
      label="Give the money back"
      title="Ask to give the money back"
      description={`You'll return ${formatMoney(r.paid_minor, r.currency)}. The approver approves it first, then you send it and mark it as sent.`}
      variant="outline"
    >
      <ActionForm action={requestRefund} submit="Ask for refund" variant="brand" closeOnSuccess>
        {(state) => (
          <>
            <input type="hidden" name="id" value={r.id} />
            <input type="hidden" name="lock" value={r.lock_version} />
            <TextArea
              label="Why are you giving it back?"
              name="reason"
              maxLength={1000}
              hint="For example: The fee went up and the change wasn't agreed."
              errors={state.fieldErrors?.reason}
            />
          </>
        )}
      </ActionForm>
    </FormDialog>
  );
}

export function RefundDecision({ request: r }: { request: RequestDetail }) {
  return (
    <div className="flex flex-wrap gap-2">
      <ActionForm
        action={decideRefund}
        submit="Approve refund"
        variant="brand"
        confirm={{
          title: "Approve the refund?",
          description: `${r.requester} will be asked to send back ${formatMoney(r.refund?.amount_minor ?? 0, r.currency)}.`,
        }}
      >
        {() => (
          <>
            <input type="hidden" name="id" value={r.id} />
            <input type="hidden" name="lock" value={r.lock_version} />
            <input type="hidden" name="decision" value="approve" />
          </>
        )}
      </ActionForm>
      <FormDialog
        label="Decline"
        title="Decline the refund"
        description="The request goes back to where it was."
        variant="outline"
      >
        <ActionForm action={decideRefund} submit="Decline refund" variant="brand" closeOnSuccess>
          {(state) => (
            <>
              <input type="hidden" name="id" value={r.id} />
              <input type="hidden" name="lock" value={r.lock_version} />
              <input type="hidden" name="decision" value="decline" />
              <TextArea
                label="Reason"
                name="note"
                maxLength={1000}
                errors={state.fieldErrors?.note}
              />
            </>
          )}
        </ActionForm>
      </FormDialog>
    </div>
  );
}

export function RefundMadeForm({ request: r, today }: { request: RequestDetail; today: string }) {
  return (
    <ActionForm
      action={markRefundMade}
      submit="Mark as sent"
      variant="brand"
      fullWidth
      className="space-y-4"
    >
      {(state) => (
        <>
          <input type="hidden" name="id" value={r.id} />
          <input type="hidden" name="lock" value={r.lock_version} />
          <TextField
            label="Date sent"
            name="paidOn"
            type="date"
            max={today}
            defaultValue={today}
            errors={state.fieldErrors?.paidOn}
          />
          <TextField
            label="Transfer reference (optional)"
            name="reference"
            maxLength={200}
            hint="Helps whoever checks the account."
            errors={state.fieldErrors?.reference}
          />
        </>
      )}
    </ActionForm>
  );
}

export function ConfirmRefundForm({ request: r }: { request: RequestDetail }) {
  return (
    <ActionForm
      action={confirmRefund}
      submit="Confirm it arrived"
      variant="brand"
      fullWidth
      confirm={{
        title: "Has the money arrived?",
        description: "Check the account first. This closes the request.",
      }}
    >
      {() => (
        <>
          <input type="hidden" name="id" value={r.id} />
          <input type="hidden" name="lock" value={r.lock_version} />
        </>
      )}
    </ActionForm>
  );
}
