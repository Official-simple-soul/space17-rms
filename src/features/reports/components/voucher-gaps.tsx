"use client";

import { ActionForm } from "@/components/ui/action-form";
import { TextField } from "@/components/ui/field";
import { Card } from "@/components/ui/surface";
import { formatDate } from "@/lib/format";
import { explainVoucherGap } from "../actions";
import type { ReportDetail } from "../schema";

const range = (g: { from: number; to: number }) =>
  g.from === g.to ? `No. ${g.from}` : `Nos. ${g.from} to ${g.to}`;

/**
 * Missing numbers in the department's voucher booklet. The head says what happened to each before the
 * report can go to Finance; Finance sees the reasons.
 */
export function VoucherGaps({ report: r }: { report: ReportDetail }) {
  if (!r.voucher_gaps.length && !r.explained_gaps.length) return null;
  return (
    <Card className="space-y-4 p-6">
      <div>
        <h2 className="font-semibold">Voucher numbers</h2>
        <p className="text-muted mt-1 text-sm">
          {r.voucher_gaps.length
            ? r.can_explain_gaps
              ? "These voucher numbers aren't on any expense. Say what happened to each, such as spoiled, cancelled or a new booklet started, before sending."
              : "These voucher numbers aren't on any expense yet. The head of department must say what happened to them."
            : "Every missing voucher number has a reason."}
        </p>
      </div>
      {r.voucher_gaps.length > 0 && (
        <ul className="space-y-3" aria-label="Missing voucher numbers">
          {r.voucher_gaps.map((g) => (
            <li
              key={`${g.from}-${g.to}`}
              className="rounded-control border-brand/20 bg-brand-soft/40 border p-4"
            >
              <p className="text-brand-strong text-sm font-semibold">Missing: {range(g)}</p>
              {r.can_explain_gaps && (
                <ActionForm
                  action={explainVoucherGap}
                  submit="Save reason"
                  size="sm"
                  className="mt-3"
                >
                  {(state) => (
                    <>
                      <input type="hidden" name="reportId" value={r.id} />
                      <input type="hidden" name="from" value={g.from} />
                      <input type="hidden" name="to" value={g.to} />
                      <TextField
                        label={`What happened to ${range(g).toLowerCase()}?`}
                        name="reason"
                        maxLength={500}
                        placeholder="Spoiled and cancelled"
                        errors={state.fieldErrors?.reason}
                      />
                    </>
                  )}
                </ActionForm>
              )}
            </li>
          ))}
        </ul>
      )}
      {r.explained_gaps.length > 0 && (
        <ul className="divide-line divide-y text-sm" aria-label="Explained voucher numbers">
          {r.explained_gaps.map((g) => (
            <li key={`${g.from}-${g.to}`} className="py-2.5 first:pt-0 last:pb-0">
              <span className="font-medium">{range(g)}:</span> {g.reason}
              <span className="text-muted block text-xs">
                {g.by}, {formatDate(g.at)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
