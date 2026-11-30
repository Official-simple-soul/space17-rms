"use client";

import { ActionForm } from "@/components/ui/action-form";
import { TextField } from "@/components/ui/field";
import { setReceiptThreshold } from "../actions";

/** From this amount, every expense needs a photo of a receipt or one of our vouchers. */
export function ReceiptRuleForm({ orgId, minor }: { orgId: string; minor: number }) {
  return (
    <ActionForm action={setReceiptThreshold} submit="Save receipt rule">
      {(state) => (
        <>
          <input type="hidden" name="orgId" value={orgId} />
          <TextField
            label="A receipt is required from (₦)"
            name="amount"
            inputMode="decimal"
            defaultValue={(minor / 100).toLocaleString("en-NG")}
            hint="From this amount, people must add a photo of the seller's receipt or one of our vouchers. Below it, a receipt is optional, but they must say why there isn't one."
            errors={state.fieldErrors?.amount}
          />
        </>
      )}
    </ActionForm>
  );
}
