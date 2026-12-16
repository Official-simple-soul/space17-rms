"use client";

import { Send } from "lucide-react";
import { ActionForm } from "@/components/ui/action-form";
import { Notice } from "@/components/ui/surface";
import { TextArea } from "@/components/ui/field";
import { FormDialog } from "@/components/ui/form-dialog";
import { formatMonth } from "@/lib/format";
import { sendBudget } from "../actions";

/** Marks the month's budget as sent, after it has gone to the funder. */
export function SendBudget({
  orgId,
  month,
  again,
  waiting,
  total,
}: {
  orgId: string;
  month: string;
  again: boolean;
  waiting: number;
  total: string;
}) {
  return (
    <FormDialog
      label={
        <>
          <Send className="size-4" aria-hidden />
          {again ? "Mark as sent again" : "Mark as sent"}
        </>
      }
      variant="brand"
      title={`Mark the ${formatMonth(month)} budget as sent`}
      description={`Do this once the Excel file has gone out. A copy of the budget as it is now, ${total}, is kept, and anything added later is marked.`}
    >
      <ActionForm action={sendBudget} submit="Mark as sent" closeOnSuccess>
        {(state) => (
          <>
            <input type="hidden" name="orgId" value={orgId} />
            <input type="hidden" name="month" value={month} />
            {again && (
              <Notice>
                It was sent before. This records a new version; the earlier one is kept.
              </Notice>
            )}
            {waiting > 0 && (
              <Notice tone="alert">
                {waiting} {waiting === 1 ? "item is" : "items are"} still waiting for approval. They
                go in at the amount asked.
              </Notice>
            )}
            <TextArea
              label="Note (optional)"
              name="note"
              maxLength={500}
              hint="For example, who it was sent to."
              errors={state.fieldErrors?.note}
            />
          </>
        )}
      </ActionForm>
    </FormDialog>
  );
}
