"use client";

import { CircleAlert, CircleCheck, Download, FileSpreadsheet, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { AlertDialog } from "radix-ui";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button, buttonStyles } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { SelectField } from "@/components/ui/field";
import { Stepper } from "@/components/ui/stepper";
import { Card, Notice } from "@/components/ui/surface";
import { formatDate, formatMoney, formatMonth } from "@/lib/format";
import { cn } from "@/lib/utils";
import { previewImport, sendImport } from "../actions";
import { IMPORT_LIMIT, type ImportRow } from "../import";
import { PRIORITIES, PROVISIONS, type RequestOptions } from "../schema";

const STEPS = ["Download the template", "Upload it", "Check and send"];
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function RequestImport({
  orgId,
  base,
  currency,
  budget,
  kind = "requests",
  units = [],
}: {
  orgId: string;
  base: string;
  currency: string;
  budget: RequestOptions["budget"];
  /** A unit's monthly budget, on its own template, rather than any requests. */
  kind?: "requests" | "budget";
  units?: RequestOptions["departments"];
}) {
  const isBudget = kind === "budget";
  const noun = isBudget ? "item" : "request";
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<ImportRow[] | null>(null);
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"reading" | "sending" | null>(null);
  // A budget is usually for next month; other uploads go where a new request would.
  const [month, setMonth] = useState(
    isBudget ? (budget.months[1]?.month ?? budget.default_month) : budget.default_month,
  );
  const [unit, setUnit] = useState(units[0]?.id ?? "");
  const good = rows?.filter((r) => !r.errors.length) ?? [];
  const bad = (rows?.length ?? 0) - good.length;
  const total = good.reduce((sum, r) => sum + r.totalMinor, 0);

  async function read(file: File | undefined) {
    if (!file) return;
    setBusy("reading");
    setError("");
    setFileName(file.name);
    const form = new FormData();
    form.set("orgId", orgId);
    form.set("file", file);
    form.set("kind", kind);
    form.set("departmentId", unit);
    try {
      const result = await previewImport(form);
      if (result.ok) setRows(result.rows);
      else {
        setRows(null);
        setError(result.message);
      }
    } catch {
      setError("The file couldn't be checked. Check your connection and try again.");
    } finally {
      setBusy(null);
      if (input.current) input.current.value = "";
    }
  }

  async function send() {
    setBusy("sending");
    try {
      const result = await sendImport(orgId, good, month);
      if (!result.ok) {
        setBusy(null);
        return toast.error("Nothing was sent.", { description: result.message });
      }
      toast.success(`${plural(result.count, noun)} sent for approval.`);
      router.push(base);
    } catch {
      setBusy(null);
      toast.error("We couldn't confirm that worked. Check My requests before trying again.");
    }
  }

  return (
    <>
      <Stepper steps={STEPS} current={rows ? 2 : 0} />
      <div className="stagger grid gap-5 lg:grid-cols-2">
        <Card className="p-6">
          <h2 className="flex items-center gap-2 font-semibold">
            <FileSpreadsheet className="size-4" aria-hidden />
            1. Download the template
          </h2>
          <p className="text-muted mt-1.5 text-sm">
            {isBudget
              ? "One row for each item: what it is, how many and the price of one. The total works itself out. Instructions are on the second sheet."
              : "One row for each request. Your departments are in a dropdown. Instructions are on the second sheet."}
          </p>
          <a
            href={isBudget ? `${base}/budget/template?unit=${unit}` : `${base}/import/template`}
            download
            className={buttonStyles({ variant: "outline", className: "mt-5" })}
          >
            <Download className="size-4" aria-hidden />
            Download template
          </a>
        </Card>
        <Card className="p-6">
          <h2 className="flex items-center gap-2 font-semibold">
            <Upload className="size-4" aria-hidden />
            2. Upload the filled sheet
          </h2>
          <p className="text-muted mt-1.5 text-sm">
            Up to {IMPORT_LIMIT} {noun}s. We check every row first, so nothing is sent yet.
          </p>
          {isBudget && units.length > 1 && (
            <div className="mt-4 max-w-xs">
              <SelectField
                label="Which unit is this budget for?"
                name="unit"
                value={unit}
                onChange={(e) => {
                  setUnit(e.target.value);
                  setRows(null);
                }}
              >
                {units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </SelectField>
            </div>
          )}
          <label className="sr-only" htmlFor="import-file">
            Filled sheet
          </label>
          <input
            ref={input}
            id="import-file"
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="sr-only"
            onChange={(e) => read(e.target.files?.[0])}
          />
          <Button
            type="button"
            variant={rows ? "outline" : "brand"}
            className="mt-5"
            loading={busy === "reading"}
            disabled={busy !== null}
            onClick={() => input.current?.click()}
          >
            <Upload className="size-4" aria-hidden />
            {rows ? "Choose another file" : "Choose file"}
          </Button>
          {fileName && !error && rows && (
            <p className="text-muted mt-2 text-xs">Checked {fileName}</p>
          )}
          {error && (
            <div className="mt-4">
              <Notice tone="alert">{error}</Notice>
            </div>
          )}
        </Card>
      </div>

      {rows && (
        <Card className="animate-rise mt-6 p-0">
          <div className="border-line flex flex-wrap items-center justify-between gap-4 border-b p-6">
            <div>
              <h2 className="font-semibold">Check before sending</h2>
              <p className="text-muted mt-1 text-sm" role="status">
                {plural(good.length, noun)} ready
                {good.length > 0 && `, ${formatMoney(total, currency)} in all`}
                {bad > 0 && `, ${plural(bad, "row")} with problems`}.{" "}
                {bad > 0 &&
                  "Rows with problems are left out. Fix them in the sheet and upload it again."}
              </p>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <SelectField
                label="Budget month"
                name="budgetMonth"
                value={month}
                onChange={(e) => setMonth(e.target.value)}
              >
                {budget.months.map((m) => (
                  <option key={m.month} value={m.month}>
                    {formatMonth(m.month)}
                    {m.sent ? " (budget already sent)" : ""}
                  </option>
                ))}
              </SelectField>
              <ConfirmDialog
                title={`Send ${plural(good.length, noun)} for approval?`}
                description={`They go in the ${formatMonth(month)} budget. Each one goes to the approver for its ${isBudget ? "unit" : "department"}, like a request you send yourself. Approvers get one notice for the whole upload.`}
                trigger={
                  <Button
                    type="button"
                    variant="brand"
                    disabled={!good.length || busy !== null}
                    loading={busy === "sending"}
                  >
                    Send {plural(good.length, noun)}
                  </Button>
                }
              >
                <AlertDialog.Action
                  type="button"
                  className={buttonStyles({ variant: "brand" })}
                  onClick={() => void send()}
                >
                  Send
                </AlertDialog.Action>
              </ConfirmDialog>
            </div>
          </div>
          <ul aria-label="Rows in the sheet" className="divide-line divide-y">
            {rows.map((r) => (
              <PreviewRow key={r.row} row={r} currency={currency} budget={isBudget} />
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}

function PreviewRow({
  row: r,
  currency,
  budget,
}: {
  row: ImportRow;
  currency: string;
  budget: boolean;
}) {
  const fine = !r.errors.length;
  return (
    <li className={cn("flex gap-3 px-6 py-4", !fine && "bg-brand-soft/40")}>
      {fine ? (
        <CircleCheck
          className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
          aria-label="Ready"
        />
      ) : (
        <CircleAlert className="text-brand mt-0.5 size-4 shrink-0" aria-label="Has problems" />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <p className="font-medium">
            <span className="text-muted mr-2 text-xs font-normal">Row {r.row}</span>
            {r.title || "No title"}
          </p>
          {r.totalMinor > 0 && (
            <span className="font-semibold tabular-nums">
              {formatMoney(r.totalMinor, currency)}
            </span>
          )}
        </div>
        <p className="text-muted mt-0.5 text-xs">
          {[
            r.quantity !== 1 && r.unitPriceMinor > 0
              ? `${r.quantity} × ${formatMoney(r.unitPriceMinor, currency)}`
              : r.quantity !== 1
                ? `${r.quantity} needed`
                : null,
            !budget && PROVISIONS[r.provision].label,
            r.priority !== "normal" && PRIORITIES[r.priority].label,
            !budget && r.department?.name,
            budget && r.purpose !== "Budget item" && r.purpose,
            r.neededBy && `Needed by ${formatDate(r.neededBy)}`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {!fine && (
          <ul className="text-brand-strong mt-1.5 space-y-0.5 text-xs font-medium">
            {r.errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}
