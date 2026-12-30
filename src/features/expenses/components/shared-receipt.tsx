"use client";

import { X } from "lucide-react";
import { useRouter } from "next/navigation";
import { Dialog } from "radix-ui";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { formatDate, formatMoney } from "@/lib/format";
import { joinExpenses, splitExpenseItem } from "../actions";
import type { ImportedExpense } from "../repository";

/** The most items one expense can hold. */
const MAX_ITEMS = 50;

const same = (a: string | null, b: string | null) =>
  (a ?? "").trim().replace(/\s+/g, " ").toLowerCase() ===
  (b ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/** Rows bought at the same seller on the same day are most likely on the same receipt. */
export const likelySame = (a: ImportedExpense, b: ImportedExpense) =>
  a.expense_date === b.expense_date && same(a.seller, b.seller);

/** What differs from the receipt's expense, which wins when they're joined. */
function differences(target: ImportedExpense, row: ImportedExpense) {
  const out: string[] = [];
  if (row.expense_date !== target.expense_date) out.push("date");
  if (!same(row.seller, target.seller)) out.push("seller");
  if (row.department !== target.department) out.push("unit");
  if (row.funding !== target.funding) out.push("how it was paid");
  return out;
}

const list = (words: string[]) =>
  words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

/** "Rice and 4 more" for an expense that holds several items. */
export const expenseName = (r: ImportedExpense) =>
  r.items.length > 1 ? `${r.description} and ${r.items.length - 1} more` : r.description;

function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="data-[state=open]:animate-fade fixed inset-0 z-40 bg-black/40" />
        <Dialog.Content
          onInteractOutside={(event) => {
            if ((event.target as Element).closest("[data-sonner-toaster]")) event.preventDefault();
          }}
          className="rounded-card data-[state=open]:animate-pop-in text-ink border-line bg-paper fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col border text-left shadow-xl"
        >
          <header className="flex items-start justify-between gap-4 p-5 pb-3">
            <div>
              <Dialog.Title className="text-lg font-semibold">{title}</Dialog.Title>
              <Dialog.Description className="text-muted mt-1 text-sm">
                {description}
              </Dialog.Description>
            </div>
            <Dialog.Close
              aria-label="Close"
              className="rounded-control hover:bg-ink/[0.05] grid size-9 shrink-0 place-items-center"
            >
              <X className="size-4" aria-hidden />
            </Dialog.Close>
          </header>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Meta({ row }: { row: ImportedExpense }) {
  return (
    <span className="text-muted block text-xs">
      {[row.expense_date && formatDate(row.expense_date), row.seller].filter(Boolean).join(" · ")}
    </span>
  );
}

/** Asks which other rows a just-added receipt also covers, and joins them into one expense. */
export function ShareReceiptDialog({
  target,
  candidates,
  currency,
  onClose,
}: {
  /** The expense that has the receipt. */
  target: ImportedExpense | null;
  /** Unsent rows without a receipt of their own. */
  candidates: ImportedExpense[];
  currency: string;
  onClose: () => void;
}) {
  return (
    <Modal
      open={target !== null && candidates.length > 0}
      onOpenChange={(open) => !open && onClose()}
      title="Is anything else on this receipt?"
      description={
        target ? (
          <>
            You added a receipt for <b className="text-ink">{expenseName(target)}</b>. Tick
            everything else this receipt covers. They&apos;ll become one expense.
          </>
        ) : null
      }
    >
      {target && (
        <ShareReceiptForm
          key={target.id}
          target={target}
          candidates={candidates}
          currency={currency}
          onClose={onClose}
        />
      )}
    </Modal>
  );
}

function ShareReceiptForm({
  target,
  candidates,
  currency,
  onClose,
}: {
  target: ImportedExpense;
  candidates: ImportedExpense[];
  currency: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [ticked, setTicked] = useState(
    () =>
      new Set(candidates.filter((c) => !c.no_receipt && likelySame(target, c)).map((c) => c.id)),
  );
  const chosen = candidates.filter((c) => ticked.has(c.id));
  const items = target.items.length + chosen.reduce((n, c) => n + c.items.length, 0);
  const total = target.total_minor + chosen.reduce((sum, c) => sum + c.total_minor, 0);
  const tooMany = items > MAX_ITEMS;

  function join() {
    start(async () => {
      const result = await joinExpenses(
        target.id,
        chosen.map((c) => c.id),
      );
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      toast.success(result.message);
      onClose();
      router.refresh();
    });
  }

  return (
    <>
      <ul
        aria-label="Other expenses"
        className="border-line divide-line divide-y overflow-y-auto border-y"
      >
        {candidates.map((c) => {
          const differs = differences(target, c);
          const on = ticked.has(c.id);
          return (
            <li key={c.id}>
              <label className="hover:bg-ink/[0.02] grid cursor-pointer grid-cols-[auto_1fr_auto] items-start gap-3 px-5 py-2.5 text-sm">
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() =>
                    setTicked((all) => {
                      const next = new Set(all);
                      if (next.has(c.id)) next.delete(c.id);
                      else next.add(c.id);
                      return next;
                    })
                  }
                  className="accent-brand mt-0.5 size-4"
                />
                <span className="min-w-0">
                  <span className="block font-medium">{expenseName(c)}</span>
                  <Meta row={c} />
                  {on && differs.length > 0 && (
                    <span className="mt-0.5 block text-xs text-amber-800 dark:text-amber-300">
                      Different {list(differs)}. It will take the receipt&apos;s.
                    </span>
                  )}
                </span>
                <span className="font-semibold tabular-nums">
                  {formatMoney(c.total_minor, currency)}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      <footer className="flex flex-wrap items-center justify-between gap-3 p-5 pt-4">
        <p className="text-muted text-sm" role="status">
          {tooMany ? (
            <span className="text-brand">One receipt can hold up to {MAX_ITEMS} items.</span>
          ) : (
            <>
              <b className="text-ink">
                {items} {items === 1 ? "item" : "items"}, {formatMoney(total, currency)}
              </b>
            </>
          )}
        </p>
        <div className="flex gap-2">
          <Button variant="outline" onClick={onClose} disabled={pending}>
            Not now
          </Button>
          <Button
            variant="brand"
            onClick={join}
            loading={pending}
            disabled={!chosen.length || tooMany}
          >
            {chosen.length ? `Use this receipt for ${items} items` : "Tick the items"}
          </Button>
        </div>
      </footer>
    </>
  );
}

/** For a row without a receipt: joins it to an expense whose receipt also covers it. */
export function SameReceiptAs({
  row,
  withReceipt,
  currency,
}: {
  row: ImportedExpense;
  /** Unsent expenses from this upload that already have a receipt. */
  withReceipt: ImportedExpense[];
  currency: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [choice, setChoice] = useState<string>(
    () => withReceipt.find((t) => likelySame(t, row))?.id ?? "",
  );
  const target = withReceipt.find((t) => t.id === choice);
  const differs = target ? differences(target, row) : [];

  function join() {
    if (!target) return;
    start(async () => {
      const result = await joinExpenses(target.id, [row.id]);
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      toast.success(result.message);
      setOpen(false);
      router.refresh();
    });
  }

  if (!withReceipt.length) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-muted hover:text-ink text-xs font-medium underline underline-offset-2"
      >
        Same receipt as…
      </button>
      <Modal
        open={open}
        onOpenChange={setOpen}
        title="Which receipt is it on?"
        description={
          <>
            <b className="text-ink">{row.description}</b> will become an item of the expense you
            choose, and use its receipt.
          </>
        }
      >
        <ul
          aria-label="Expenses with a receipt"
          className="border-line divide-line divide-y overflow-y-auto border-y"
        >
          {withReceipt.map((t) => (
            <li key={t.id}>
              <label className="hover:bg-ink/[0.02] grid cursor-pointer grid-cols-[auto_1fr_auto] items-start gap-3 px-5 py-2.5 text-sm">
                <input
                  type="radio"
                  name={`receipt-${row.id}`}
                  checked={choice === t.id}
                  onChange={() => setChoice(t.id)}
                  className="accent-brand mt-0.5 size-4"
                />
                <span className="min-w-0">
                  <span className="block font-medium">{expenseName(t)}</span>
                  <Meta row={t} />
                </span>
                <span className="font-semibold tabular-nums">
                  {formatMoney(t.total_minor, currency)}
                </span>
              </label>
            </li>
          ))}
        </ul>
        <footer className="flex flex-wrap items-center justify-between gap-3 p-5 pt-4">
          <p className="text-sm text-amber-800 dark:text-amber-300" role="status">
            {differs.length > 0 && `Different ${list(differs)}. It will take the receipt's.`}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button variant="brand" onClick={join} loading={pending} disabled={!target}>
              Use this receipt
            </Button>
          </div>
        </footer>
      </Modal>
    </>
  );
}

/** The items of a joined expense, each of which can be taken back out. */
export function JoinedItems({ row, currency }: { row: ImportedExpense; currency: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<number | null>(null);

  function takeOut(position: number) {
    setBusy(position);
    start(async () => {
      const result = await splitExpenseItem(row.id, position);
      setBusy(null);
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      toast.success(result.message);
      router.refresh();
    });
  }

  return (
    <ul
      aria-label={`Items of ${row.description}`}
      className="border-line divide-line mt-2 max-w-md divide-y rounded-md border text-xs"
    >
      {row.items.map((item, index) => (
        <li
          key={item.position}
          className="grid grid-cols-[1fr_auto_4.5rem] items-center gap-3 px-3 py-1.5"
        >
          <span className="min-w-0 truncate">{item.description}</span>
          <span className="tabular-nums">{formatMoney(item.total_minor, currency)}</span>
          <span className="text-right">
            {index > 0 && (
              <button
                type="button"
                onClick={() => takeOut(item.position)}
                disabled={pending}
                aria-label={`Take ${item.description} out of this receipt`}
                className="text-muted hover:text-ink font-medium underline underline-offset-2 disabled:opacity-50"
              >
                {busy === item.position ? "Taking out…" : "Take out"}
              </button>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}
