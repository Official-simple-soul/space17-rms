"use client";

import { ActionForm } from "@/components/ui/action-form";
import { SelectField, TextField } from "@/components/ui/field";
import { setBudgetSettings } from "../actions";

export function BudgetSettingsForm({
  orgId,
  day,
  variance,
}: {
  orgId: string;
  day: number;
  variance: number;
}) {
  return (
    <ActionForm action={setBudgetSettings} submit="Save budget settings">
      {(state) => (
        <>
          <input type="hidden" name="orgId" value={orgId} />
          <SelectField
            label="Units send next month's budget items by day"
            name="day"
            defaultValue={day}
            hint="Of the month before. For example, 20 means January's items are due by 20 December."
            errors={state.fieldErrors?.day}
          >
            {Array.from({ length: 28 }, (_, i) => (
              <option key={i + 1} value={i + 1}>
                {i + 1}
              </option>
            ))}
          </SelectField>
          <TextField
            label="Explain spending that differs from the budget by more than (%)"
            name="variance"
            type="number"
            inputMode="numeric"
            min={1}
            max={100}
            defaultValue={variance}
            hint="Units give a reason for any budget line spent this much over or under."
            errors={state.fieldErrors?.variance}
          />
        </>
      )}
    </ActionForm>
  );
}
