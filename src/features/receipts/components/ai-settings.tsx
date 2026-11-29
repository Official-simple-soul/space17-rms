"use client";

import { useState } from "react";
import { ActionForm } from "@/components/ui/action-form";
import { TextField } from "@/components/ui/field";
import { Notice } from "@/components/ui/surface";
import { saveAiSettings } from "../actions";

/** The admin's switch and monthly limit for AI help. */
export function AiSettingsForm({
  orgId,
  enabled,
  limit,
  used,
  configured,
}: {
  orgId: string;
  enabled: boolean;
  limit: number;
  used: number;
  configured: boolean;
}) {
  const [on, setOn] = useState(enabled);
  return (
    <ActionForm action={saveAiSettings} submit="Save AI settings" className="space-y-4">
      {(state) => (
        <>
          <input type="hidden" name="orgId" value={orgId} />
          <p className="text-muted text-sm">
            AI can suggest clearer wording for what was bought when Finance issues a Cash Purchase
            Receipt. It reads the expense and its photos. It never changes the seller, amount or
            date, and a person checks every suggestion. Only people with the &quot;Use AI&quot;
            permission see it: admins and Finance to start with.
          </p>
          {!configured && (
            <Notice>AI isn&apos;t set up on this server yet, so it stays unavailable.</Notice>
          )}
          <label className="flex items-center gap-3 text-sm font-medium">
            <input
              type="checkbox"
              name="enabled"
              checked={on}
              onChange={(e) => setOn(e.target.checked)}
              className="accent-brand size-4"
            />
            Turn on AI help
          </label>
          <TextField
            label="Monthly limit"
            name="limit"
            type="number"
            min={0}
            max={10_000}
            defaultValue={limit}
            hint={`${used} used this month.`}
            errors={state.fieldErrors?.limit}
          />
        </>
      )}
    </ActionForm>
  );
}
