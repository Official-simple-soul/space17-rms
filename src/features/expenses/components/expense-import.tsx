"use client";

import { CircleAlert, CircleCheck, Download, FileSpreadsheet, Upload } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { ActionForm } from "@/components/ui/action-form";
import { Button, buttonStyles } from "@/components/ui/button";
import { Stepper } from "@/components/ui/stepper";
import { Badge, Card, Notice } from "@/components/ui/surface";
import { FileUploader } from "@/features/files/components/file-uploader";
import type { Attachment } from "@/features/files/schema";
import { formatDate, formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  createImport,
  discardImported,
  previewImport,
  sendImported,
  startExpenseFile,
} from "../actions";
import { IMPORT_LIMIT, type ImportRow } from "../import";
import type { ImportedExpense } from "../repository";
import { FUNDING, STATUSES } from "../schema";
import { expenseName, JoinedItems, SameReceiptAs, ShareReceiptDialog } from "./shared-receipt";

const STEPS = ["Download the template", "Upload it", "Add receipts and send"];
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function ImportUpload({
  orgId,
  base,
  currency,
}: {
  orgId: string;
  base: string;
  currency: string;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<ImportRow[] | null>(null);
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"reading" | "saving" | null>(null);
  const good = rows?.filter((r) => !r.errors.length) ?? [];
  const bad = (rows?.length ?? 0) - good.length;

  async function read(file: File | undefined) {
    if (!file) return;
    setBusy("reading");
    setError("");
    setFileName(file.name);
    const form = new FormData();
    form.set("orgId", orgId);
    form.set("file", file);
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

  async function create() {
    setBusy("saving");
    try {
      const result = await createImport(orgId, good);
      if (!result.ok) {
        setBusy(null);
        return toast.error("Nothing was added.", { description: result.message });
      }
      toast.success(`${plural(good.length, "expense")} added as drafts.`);
      router.push(`${base}/import/${result.batch}`);
    } catch {
      setBusy(null);
      toast.error("We couldn't confirm that worked. Check My expenses before trying again.");
    }
  }

  return (
    <>
      <Stepper steps={STEPS} current={rows ? 1 : 0} />
      <div className="stagger grid gap-5 lg:grid-cols-2">
        <Card className="p-6">
          <h2 className="flex items-center gap-2 font-semibold">
            <FileSpreadsheet className="size-4" aria-hidden />
            1. Download the template
          </h2>
          <p className="text-muted mt-1.5 text-sm">
            One row for each expense. Your units are in a dropdown. Instructions are on the second
            sheet.
          </p>
          <a
            href={`${base}/import/template`}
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
            Up to {IMPORT_LIMIT} expenses. We check every row first, so nothing is added yet.
          </p>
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
              <h2 className="font-semibold">Check before adding</h2>
              <p className="text-muted mt-1 text-sm" role="status">
                {plural(good.length, "expense")} ready
                {bad > 0 && `, ${plural(bad, "row")} with problems`}.{" "}
                {bad > 0 &&
                  "Rows with problems are left out. Fix them in the sheet and upload it again."}
              </p>
            </div>
            <Button
              type="button"
              variant="brand"
              disabled={!good.length || busy !== null}
              loading={busy === "saving"}
              onClick={create}
            >
              Add {plural(good.length, "expense")}
            </Button>
          </div>
          <ul aria-label="Rows in the sheet" className="divide-line divide-y">
            {rows.map((r) => (
              <PreviewRow key={r.row} row={r} currency={currency} />
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}

function PreviewRow({ row: r, currency }: { row: ImportRow; currency: string }) {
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
            {r.description || "No description"}
          </p>
          {r.amountMinor > 0 && (
            <span className="font-semibold tabular-nums">
              {formatMoney(r.amountMinor, currency)}
            </span>
          )}
        </div>
        <p className="text-muted mt-0.5 text-xs">
          {[
            r.date && formatDate(r.date),
            r.seller,
            r.department?.name,
            FUNDING[r.funding],
            r.noReceipt ? "No receipt" : "Has a receipt",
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

const open = (status: ImportedExpense["status"]) => status === "draft" || status === "returned";

export function ImportChecklist({
  orgId,
  batch,
  base,
  currency,
  rows,
}: {
  orgId: string;
  batch: string;
  base: string;
  currency: string;
  rows: ImportedExpense[];
}) {
  const router = useRouter();
  const [files, setFiles] = useState<Record<string, Attachment[]>>({});
  const [sharing, setSharing] = useState<string | null>(null);
  const hasReceipt = (r: ImportedExpense) => r.receipts > 0 || (files[r.id]?.length ?? 0) > 0;
  // Only drafts that were never sent can share a receipt.
  const joinable = rows.filter((r) => r.status === "draft");
  const withReceipt = joinable.filter(hasReceipt);
  const sharingWith = joinable.find((r) => r.id === sharing) ?? null;
  const ready = rows.filter((r) => open(r.status) && (r.no_receipt || hasReceipt(r)));
  const waiting = rows.filter((r) => open(r.status) && !r.no_receipt && !hasReceipt(r));
  const sent = rows.filter((r) => !open(r.status));
  // Only drafts that were never sent can be deleted.
  const discardable = waiting.filter((r) => r.status === "draft");
  const total = rows.reduce((sum, r) => sum + r.total_minor, 0);

  return (
    <>
      <ShareReceiptDialog
        target={sharingWith}
        candidates={joinable.filter((r) => r.id !== sharing && !hasReceipt(r))}
        currency={currency}
        onClose={() => setSharing(null)}
      />
      <Stepper steps={STEPS} current={2} />
      <Card className="p-0">
        <div className="border-line flex flex-wrap items-center justify-between gap-4 border-b p-6">
          <div>
            <h2 className="font-semibold">
              {plural(rows.length, "expense")}, {formatMoney(total, currency)}
            </h2>
            <p className="text-muted mt-1 text-sm" role="status">
              {waiting.length > 0
                ? `${plural(waiting.length, "expense")} still ${waiting.length === 1 ? "needs" : "need"} a receipt. `
                : ready.length > 0
                  ? "Everything has what it needs. "
                  : ""}
              {ready.length > 0 && `${ready.length} ready to send.`}
              {sent.length > 0 &&
                (sent.length === rows.length
                  ? "All sent to your head of unit. You're done."
                  : ` ${sent.length} already sent.`)}
            </p>
          </div>
          {ready.length > 0 && (
            <ActionForm
              action={sendImported}
              submit={`Send ${ready.length} to head`}
              variant="brand"
              confirm={{
                title: `Send ${plural(ready.length, "expense")} to your head of unit?`,
                description: waiting.length
                  ? `The ${plural(waiting.length, "expense")} without a receipt stay as drafts.`
                  : "You can't change them while they're being reviewed.",
              }}
            >
              {() => (
                <>
                  <input type="hidden" name="orgId" value={orgId} />
                  <input type="hidden" name="batch" value={batch} />
                </>
              )}
            </ActionForm>
          )}
          {ready.length === 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {discardable.length > 0 && (
                <ActionForm
                  action={discardImported}
                  submit={`Discard ${discardable.length}`}
                  variant="danger"
                  confirm={{
                    title: `Discard ${plural(discardable.length, "expense")} without a receipt?`,
                    description:
                      "They're deleted, with any files on them. Expenses already sent stay as they are.",
                  }}
                >
                  {() => (
                    <>
                      <input type="hidden" name="orgId" value={orgId} />
                      <input type="hidden" name="batch" value={batch} />
                      <input type="hidden" name="slug" value={base.split("/")[2]} />
                    </>
                  )}
                </ActionForm>
              )}
              <Link
                href={base}
                className={buttonStyles({ variant: "primary" })}
                onClick={() =>
                  waiting.length > 0 &&
                  toast.success(
                    `${plural(waiting.length, "expense")} kept as ${waiting.length === 1 ? "a draft" : "drafts"} in My expenses.`,
                  )
                }
              >
                Finish
              </Link>
            </div>
          )}
        </div>
        <ul aria-label="Added expenses" className="divide-line divide-y">
          {rows.map((r) => (
            <li key={r.id} className="grid gap-3 px-6 py-4 md:grid-cols-[1fr_auto]">
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-3">
                  <Link href={`${base}/${r.id}`} className="font-medium hover:underline">
                    {expenseName(r)}
                  </Link>
                  <span className="font-semibold tabular-nums">
                    {formatMoney(r.total_minor, currency)}
                  </span>
                </div>
                <p className="text-muted mt-0.5 text-xs">
                  {[r.expense_date && formatDate(r.expense_date), r.seller, r.department]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {r.items.length > 1 && r.status === "draft" && (
                  <JoinedItems row={r} currency={currency} />
                )}
                {r.no_receipt && open(r.status) && (
                  <p className="text-muted mt-1 text-xs">No receipt: {r.no_receipt_reason}</p>
                )}
                {!r.no_receipt && open(r.status) && (
                  <div className="mt-3 max-w-md">
                    <FileUploader
                      label="Add receipt"
                      field="vendor_receipt"
                      files={files[r.id] ?? []}
                      onChange={(update) => {
                        setFiles((all) => ({ ...all, [r.id]: update(all[r.id] ?? []) }));
                        // A file was added, not removed: ask what else this receipt covers.
                        if (update([]).length > 0 && r.status === "draft" && !hasReceipt(r))
                          setSharing(r.id);
                        router.refresh();
                      }}
                      start={(file) =>
                        startExpenseFile({ ...file, expenseId: r.id, kind: "vendor_receipt" })
                      }
                    />
                    {r.status === "draft" && !hasReceipt(r) && (
                      <div className="mt-1.5">
                        <SameReceiptAs
                          row={r}
                          withReceipt={withReceipt.filter((t) => t.id !== r.id)}
                          currency={currency}
                        />
                      </div>
                    )}
                    {r.receipts > 0 && !files[r.id]?.length && (
                      <p className="text-muted mt-1 text-xs">
                        {plural(r.receipts, "receipt")} added.{" "}
                        <Link href={`${base}/new?draft=${r.id}`} className="underline">
                          See or change
                        </Link>
                      </p>
                    )}
                  </div>
                )}
              </div>
              <div className="flex items-start gap-3 md:flex-col md:items-end">
                {!open(r.status) ? (
                  <Badge tone="solid">{STATUSES[r.status]}</Badge>
                ) : r.no_receipt || hasReceipt(r) ? (
                  <Badge>Ready to send</Badge>
                ) : (
                  <Badge tone="alert">Needs receipt</Badge>
                )}
                {open(r.status) && (
                  <Link
                    href={`${base}/new?draft=${r.id}`}
                    className="text-muted text-xs font-medium hover:underline"
                  >
                    Edit
                  </Link>
                )}
              </div>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
