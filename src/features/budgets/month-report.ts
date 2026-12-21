import { z } from "zod";
import { requestStatus } from "@/features/requests/schema";

const reportStatus = z.enum(["draft", "under_review", "returned", "approved", "waived"]);

export const monthReport = z.object({
  month: z.iso.date(),
  currency: z.string(),
  variance_pct: z.number(),
  budget_sent: z.boolean(),
  units: z.array(
    z.object({
      department: z.string(),
      in_budget: z.boolean().default(true),
      budget_minor: z.number(),
      brought_forward_minor: z.number(),
      released_minor: z.number(),
      confirmed_minor: z.number(),
      given_back_minor: z.number(),
      spent_minor: z.number(),
      corrections_minor: z.number(),
      personal_minor: z.number(),
      carried_forward_minor: z.number(),
      report: z
        .object({
          id: z.uuid(),
          number: z.string().nullable(),
          status: reportStatus,
          submitted_at: z.string().nullable(),
        })
        .nullable(),
      expenses: z.number(),
      missing_receipts: z.number(),
      variances: z.array(
        z.object({
          budgeted_minor: z.number(),
          spent_minor: z.number(),
          flagged: z.boolean(),
          note: z.string().nullable(),
        }),
      ),
    }),
  ),
  changes: z.array(
    z.object({
      number: z.string().nullable(),
      title: z.string(),
      department: z.string().nullable(),
      status: requestStatus,
      asked_minor: z.number(),
      approved_minor: z.number().nullable(),
      refund_minor: z.number().nullable(),
      added_after_budget: z.boolean(),
      reason: z.string().nullable(),
    }),
  ),
  expenses: z.array(
    z.object({
      id: z.uuid(),
      date: z.string(),
      department: z.string(),
      description: z.string(),
      seller: z.string(),
      total_minor: z.number(),
      funding: z.enum(["department", "personal"]),
      status: z.string(),
      receipt_kind: z.string().nullable(),
      voucher_number: z.number().nullable(),
      evidence: z.enum(["vendor_receipt", "missing"]),
      no_receipt_reason: z.string().nullable(),
      quantity: z.number().nullable().default(null),
      by: z.string(),
      request: z.string().nullable(),
      files: z.array(
        z.object({ path: z.string(), name: z.string(), mime: z.string(), size: z.number() }),
      ),
    }),
  ),
});
export type MonthReport = z.infer<typeof monthReport>;
export type Unit = MonthReport["units"][number];

/** Spending as the unit's report shows it: expenses from unit money plus approved corrections. */
export const spentOf = (u: Unit) => u.spent_minor + u.corrections_minor;

export const REPORT_STATUS = {
  draft: "Not sent yet",
  under_review: "Under review",
  returned: "Returned to the unit",
  approved: "Approved",
  waived: "Excused",
} as const;

export const reportStatusOf = (u: Unit) =>
  u.report ? REPORT_STATUS[u.report.status] : "Not started";

export const settled = (u: Unit) =>
  u.report?.status === "approved" || u.report?.status === "waived";

const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "application/pdf": "pdf",
};

/** A short, safe name: letters, digits and dashes only, so links work everywhere. */
const clean = (value: string, max: number) =>
  value
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max) || "file";

/**
 * Where each expense's files go in the zip: a folder per unit, each file named with the S/N of the
 * expense's row on the unit's tab, its date and the seller. The S/N follows the order of
 * `expenses`, which is the order of the rows. Every path is unique; the first file of each expense
 * is the one the sheet links to.
 */
export function receiptPaths(expenses: MonthReport["expenses"]) {
  const used = new Set<string>();
  const rows = new Map<string, number>();
  const paths = new Map<string, { path: string; source: string }[]>();
  for (const e of expenses) {
    const sn = (rows.get(e.department) ?? 0) + 1;
    rows.set(e.department, sn);
    const list = e.files.map((f) => {
      const ext =
        EXTENSIONS[f.mime] ?? f.name.match(/\.([A-Za-z0-9]{1,5})$/)?.[1]?.toLowerCase() ?? "bin";
      const stem = `Receipts/${clean(e.department, 40)}/${sn}_${e.date}_${clean(e.seller || e.description, 40)}`;
      let path = `${stem}.${ext}`;
      for (let n = 2; used.has(path.toLowerCase()); n++) path = `${stem}_${n}.${ext}`;
      used.add(path.toLowerCase());
      return { path, source: f.path };
    });
    paths.set(e.id, list);
  }
  return paths;
}
