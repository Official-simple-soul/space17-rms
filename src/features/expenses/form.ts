import { isDate } from "@/lib/data-view";
import { formatMoney } from "@/lib/format";
import { itemErrors, lineTotal, type ItemDraft } from "@/lib/line-items";

export type ExpenseForm = {
  description: string;
  date: string;
  departmentId: string;
  seller: string;
  phone: string;
  noReceipt: boolean;
  reason: string;
  receiptKind: "seller" | "voucher" | null;
  items: ItemDraft[];
  /** Files already uploaded as the vendor's receipt. */
  receipts: number;
};
export type ExpenseErrors = Partial<
  Record<
    | "description"
    | "date"
    | "department"
    | "seller"
    | "phone"
    | "reason"
    | "receipt"
    | "kind"
    | "list",
    string
  >
> & { items: Record<string, string> };

/** True when an expense on this date may go without a receipt, whatever the amount. */
export const receiptsOptional = (date: string, optionalBefore: string | null) =>
  !!optionalBefore && isDate(date) && date < optionalBefore;

/** Mirrors the database's checks so problems show beside the answer; null when ready to submit. */
export function checkExpense(
  f: ExpenseForm,
  today: string,
  /** From this amount, in kobo, a receipt is required. */
  receiptFrom: number,
  currency = "NGN",
  /** Expenses dated before this day (YYYY-MM-DD) may go without a receipt at any amount. */
  optionalBefore: string | null = null,
): ExpenseErrors | null {
  const errors: ExpenseErrors = { items: itemErrors(f.items) };
  if (f.description.trim().length < 3) errors.description = "Say what was bought.";
  if (!isDate(f.date)) errors.date = "Choose the date of purchase.";
  else if (f.date > today) errors.date = "The date can't be in the future.";
  else if (Date.parse(today) - Date.parse(f.date) > 366 * 86_400_000)
    errors.date = "Choose a date within the last year.";
  if (!f.departmentId) errors.department = "Choose a unit.";
  if (f.seller.trim().length < 2) errors.seller = "Say who you bought from.";
  if (f.phone.trim() && !/^\+?[0-9 ()-]{7,20}$/.test(f.phone.trim()))
    errors.phone = "Check the number, or leave it blank.";
  if (!f.items.length) errors.list = "Add at least one item.";
  const total = f.items.reduce((sum, i) => sum + lineTotal(i), 0);
  if (f.noReceipt) {
    if (total >= receiptFrom && !receiptsOptional(f.date, optionalBefore))
      errors.receipt = `A receipt is needed from ${formatMoney(receiptFrom, currency)}.`;
    else if (f.receipts) errors.receipt = "Remove the receipt, or choose I have a receipt.";
    if (f.reason.trim().length < 5) errors.reason = "Say why there is no receipt.";
  } else {
    if (!f.receipts) errors.receipt = "Add a photo of the receipt.";
    if (!f.receiptKind) errors.kind = "Is it the seller's receipt or our voucher?";
  }
  const clean = Object.keys(errors).length === 1 && !Object.keys(errors.items).length;
  return clean ? null : errors;
}
