"use client";

import { Eye } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { SelectField, TextArea, TextField } from "@/components/ui/field";
import { FormDialog } from "@/components/ui/form-dialog";
import { Badge, Card, Notice } from "@/components/ui/surface";
import { FileUploader } from "@/features/files/components/file-uploader";
import { Files } from "@/features/files/components/files";
import type { RequestDetail } from "@/features/requests/schema";
import type { ActionState } from "@/lib/action-state";
import { formatDate, formatMoney } from "@/lib/format";
import {
  confirmPayment,
  flagRequest,
  releaseFunds,
  revealBankAccount,
  startProof,
  voidPayment,
} from "../actions";
import { METHODS } from "../schema";

export type Payment = RequestDetail["payments"][number];

/** When and how the funds went out. Shared by releasing one request and many. */
export function ReleaseFields({
  today,
  errors,
}: {
  today: string;
  errors?: Record<string, string[] | undefined>;
}) {
  return (
    <>
      <div className="grid gap-5 sm:grid-cols-2">
        <TextField
          label="Date released"
          name="paidOn"
          type="date"
          defaultValue={today}
          max={today}
          errors={errors?.paidOn}
        />
        <SelectField label="Method" name="method" defaultValue="bank_transfer">
          {Object.entries(METHODS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </SelectField>
      </div>
      <TextField label="Reference (optional)" name="reference" maxLength={80} />
      <TextArea label="Note (optional)" name="note" maxLength={500} />
    </>
  );
}

function ReleaseForm({ request: r, today }: { request: RequestDetail; today: string }) {
  const amount = (r.approved_minor ?? 0) - r.paid_minor;
  return (
    <ActionForm
      action={releaseFunds}
      submit="Release funds"
      variant="brand"
      closeOnSuccess
      confirm={{
        title:
          amount > 0
            ? `Release ${formatMoney(amount, r.currency)}?`
            : "Release it to the approver?",
        description:
          "This records that the full approved amount was released to the approver. It doesn't move money.",
      }}
    >
      {(state) => (
        <>
          <input type="hidden" name="orgId" value={r.org_id} />
          <input type="hidden" name="ids" value={r.id} />
          <p className="text-sm">
            The full approved amount, <strong>{formatMoney(amount, r.currency)}</strong>, is
            released to the approver, who sends it on or buys the item.
          </p>
          <ReleaseFields today={today} errors={state.fieldErrors} />
          <p className="text-muted text-xs">You can add proof after releasing.</p>
        </>
      )}
    </ActionForm>
  );
}

/** Finance asks a question before releasing. Everyone who can see the request can read it. */
function FlagForm({ request: r }: { request: RequestDetail }) {
  return (
    <FormDialog
      label="Needs review"
      title="Mark as needing review"
      description="Your question goes in the conversation, and the approver is told. Release the funds once it's answered, or the approver returns it to the requester."
      variant="outline"
    >
      <ActionForm
        action={flagRequest}
        submit="Mark as needing review"
        variant="brand"
        closeOnSuccess
      >
        {(state) => (
          <>
            <input type="hidden" name="id" value={r.id} />
            <input type="hidden" name="lock" value={r.lock_version} />
            <TextArea
              label="What needs clarifying?"
              name="question"
              maxLength={1000}
              hint="For example: Which supplier is this from?"
              errors={state.fieldErrors?.question}
            />
          </>
        )}
      </ActionForm>
    </FormDialog>
  );
}

export function BankDetails({ request: r }: { request: RequestDetail }) {
  const [number, setNumber] = useState("");
  const [problem, setProblem] = useState("");
  const [pending, setPending] = useState(false);
  if (!r.bank) return <Notice>{r.requester} hasn&apos;t added bank details.</Notice>;
  async function reveal() {
    setPending(true);
    setProblem("");
    try {
      const result = await revealBankAccount(r.id);
      if ("number" in result) setNumber(result.number);
      else setProblem(result.message);
    } catch {
      setProblem("Couldn't load the details. Try again.");
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="rounded-control border-line border p-4 text-sm">
      <p className="text-muted text-xs">{r.requester}&apos;s bank details</p>
      <p className="mt-1 font-medium">{r.bank.account_name}</p>
      <p>{r.bank.bank_name}</p>
      <p className="mt-1 font-mono" data-testid="account-number">
        {number || `•••• ${r.bank.last_digits}`}
      </p>
      <p className="text-muted mt-1 text-xs">Last changed {formatDate(r.bank.updated_at)}</p>
      {problem && (
        <p role="alert" className="text-brand-strong mt-2 text-xs font-medium">
          {problem}
        </p>
      )}
      {!number && (
        <>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="mt-3"
            loading={pending}
            onClick={reveal}
          >
            <Eye className="size-4" aria-hidden />
            Reveal number
          </Button>
          <p className="text-muted mt-2 text-xs">Each reveal is recorded.</p>
        </>
      )}
    </div>
  );
}

type Action = (state: ActionState, form: FormData) => Promise<ActionState>;

/** One recorded payment: who was paid, proof, and confirming or voiding it. */
export function PaymentItem({
  payment: p,
  currency,
  lock,
  filesBase,
  canConfirm,
  canVoid,
  refunded = false,
  confirm = confirmPayment,
  voidAction = voidPayment,
}: {
  payment: Payment;
  currency: string;
  lock: number;
  filesBase: string;
  canConfirm: boolean;
  canVoid: boolean;
  /** The money was given back. */
  refunded?: boolean;
  confirm?: Action;
  voidAction?: Action;
}) {
  const router = useRouter();
  const voided = p.status === "voided";
  return (
    <li className="space-y-3 py-4 text-sm first:pt-0 last:pb-0">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className={`font-semibold tabular-nums ${voided ? "line-through" : ""}`}>
            {formatMoney(p.amount_minor, currency)}
          </p>
          <p className="text-muted text-xs">
            {p.number} · {formatDate(p.paid_on)} · {METHODS[p.method]}
          </p>
        </div>
        <Badge tone={voided ? "alert" : p.confirmed_at || refunded ? "solid" : "neutral"}>
          {voided
            ? "Voided"
            : refunded
              ? "Given back"
              : p.confirmed_at
                ? "Confirmed"
                : "Not confirmed"}
        </Badge>
      </div>
      <p className="text-xs">
        To {p.payee}, recorded by {p.recorded_by}
        {p.reference && ` · Ref ${p.reference}`}
      </p>
      {p.note && <p className="text-xs whitespace-pre-wrap">{p.note}</p>}
      {p.void_reason && <p className="text-brand-strong text-xs">Voided: {p.void_reason}</p>}
      {p.proofs.length > 0 && <Files files={p.proofs} base={filesBase} />}
      {p.can_add_proof && p.proofs.length < 5 && (
        <FileUploader
          label="Add proof"
          files={[]}
          start={(file) => startProof({ ...file, paymentId: p.id })}
          onChange={() => router.refresh()}
        />
      )}
      <div className="flex flex-wrap gap-2">
        {canConfirm && !voided && !p.confirmed_at && (
          <ActionForm
            action={confirm}
            submit="I received this"
            variant="brand"
            size="sm"
            className="space-y-2"
            closeOnSuccess
            confirm={{
              title: "Confirm this payment?",
              description: `You're confirming ${formatMoney(p.amount_minor, currency)} was received.`,
            }}
          >
            {() => <input type="hidden" name="id" value={p.id} />}
          </ActionForm>
        )}
        {canVoid && !voided && (
          <FormDialog
            label="Void"
            ariaLabel={`Void ${p.number}`}
            title={`Void ${p.number}`}
            description="Use this when a payment failed or was recorded by mistake. The balance becomes due again."
            variant="outline"
            size="sm"
          >
            <ActionForm action={voidAction} submit="Void payment" variant="brand" closeOnSuccess>
              {(state) => (
                <>
                  <input type="hidden" name="id" value={p.id} />
                  <input type="hidden" name="lock" value={lock} />
                  <TextArea
                    label="Reason"
                    name="reason"
                    maxLength={500}
                    errors={state.fieldErrors?.reason}
                  />
                </>
              )}
            </ActionForm>
          </FormDialog>
        )}
      </div>
    </li>
  );
}

export function PaymentsCard({
  request: r,
  filesBase,
  today,
}: {
  request: RequestDetail;
  filesBase: string;
  today: string;
}) {
  const approved = r.approved_minor ?? 0;
  const paying =
    approved > 0 &&
    [
      "approved",
      "needs_review",
      "funds_released",
      "part_paid",
      "paid",
      "received",
      "accounted",
      "closed",
      "handed_over",
    ].includes(r.status);
  // Payments stay visible while the request is changed or the money is given back. An item given
  // from stock costs nothing, but finance still releases it so the approver can deliver it.
  if (!paying && !r.payments.length && !r.can_release) return null;
  const totals = paying
    ? ([
        ["Approved", approved],
        ["Released", r.paid_minor],
        ["Still to release", approved - r.paid_minor],
      ] as const)
    : ([["Released", r.paid_minor]] as const);
  return (
    <Card className="space-y-5 p-6">
      <h2 className="font-semibold">Funds</h2>
      {paying || r.payments.length ? (
        <dl className="space-y-1.5 text-sm">
          {totals.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-3 last:font-semibold">
              <dt>{label}</dt>
              <dd className="tabular-nums">{formatMoney(value, r.currency)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-muted text-sm">
          No money is needed. Release it so the approver can deliver it.
        </p>
      )}
      {r.status === "needs_review" && (
        <Notice tone="alert">
          Needs review. The question is in the conversation; release the funds once it&apos;s
          answered.
        </Notice>
      )}
      {r.can_release && (
        <div className="flex flex-wrap gap-2">
          <FormDialog label="Release funds" title={`Release funds for ${r.number}`} variant="brand">
            <ReleaseForm request={r} today={today} />
          </FormDialog>
          {r.can_flag && <FlagForm request={r} />}
        </div>
      )}
      {r.payments.length > 0 && (
        <ul className="divide-line border-line divide-y border-t pt-4">
          {r.payments.map((p) => (
            <PaymentItem
              key={p.id}
              payment={p}
              currency={r.currency}
              lock={r.lock_version}
              filesBase={filesBase}
              canConfirm={r.is_requester && ["part_paid", "paid", "received"].includes(r.status)}
              canVoid={r.can_void}
              refunded={r.status === "refunded"}
            />
          ))}
        </ul>
      )}
    </Card>
  );
}
