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
          category: z.string(),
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
      category: z.string().nullable(),
      description: z.string(),
      seller: z.string(),
      total_minor: z.number(),
      funding: z.enum(["department", "personal"]),
      status: z.string(),
      receipt_kind: z.string().nullable(),
      voucher_number: z.number().nullable(),
      evidence: z.enum(["vendor_receipt", "missing"]),
      no_receipt_reason: z.string().nullable(),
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
  under_review: "With Finance",
  returned: "Returned to the unit",
  approved: "Approved",
  waived: "Excused",
} as const;

export const reportStatusOf = (u: Unit) =>
  u.report ? REPORT_STATUS[u.report.status] : "Not started";

export const settled = (u: Unit) =>
  u.report?.status === "approved" || u.report?.status === "waived";

/** In words, what happened to a budget item. */
export function changeOf(c: MonthReport["changes"][number]) {
  if (c.status === "rejected") return "Not approved";
  if (c.status === "cancelled") return "Withdrawn";
  if (c.refund_minor !== null) return "Money given back";
  if (c.added_after_budget) return "Added after the budget was sent";
  if (c.approved_minor !== null && c.approved_minor < c.asked_minor) return "Approved for less";
  if (c.approved_minor !== null && c.approved_minor > c.asked_minor) return "Approved for more";
  return "Changed after it was sent";
}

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
 * Where each expense's files go in the zip, by unit and date, named after the seller.
 * Every path is unique; the first file of each expense is the one the sheet links to.
 */
export function receiptPaths(expenses: MonthReport["expenses"]) {
  const used = new Set<string>();
  const paths = new Map<string, { path: string; source: string }[]>();
  for (const e of expenses) {
    const list = e.files.map((f) => {
      const ext =
        EXTENSIONS[f.mime] ?? f.name.match(/\.([A-Za-z0-9]{1,5})$/)?.[1]?.toLowerCase() ?? "bin";
      const stem = `Receipts/${clean(e.department, 40)}/${e.date}_${clean(e.seller || e.description, 40)}`;
      let path = `${stem}.${ext}`;
      for (let n = 2; used.has(path.toLowerCase()); n++) path = `${stem}_${n}.${ext}`;
      used.add(path.toLowerCase());
      return { path, source: f.path };
    });
    paths.set(e.id, list);
  }
  return paths;
}

/** Points worth the funder's attention, in plain sentences. */
export function notesOf(report: MonthReport) {
  const notes: string[] = [];
  if (!report.budget_sent) notes.push("The budget for this month was not marked as sent.");
  for (const u of report.units) {
    if (!settled(u))
      notes.push(`${u.department}: monthly report is ${reportStatusOf(u).toLowerCase()}.`);
    if (u.missing_receipts)
      notes.push(
        `${u.department}: ${u.missing_receipts} ${u.missing_receipts === 1 ? "expense has" : "expenses have"} no receipt; the reason is on the Expenses sheet.`,
      );
    if (u.personal_minor)
      notes.push(
        `${u.department}: staff paid ${(u.personal_minor / 100).toLocaleString("en-NG", { minimumFractionDigits: 2 })} ${report.currency} from their own money, repaid separately; it is not in Spent.`,
      );
    if (u.corrections_minor)
      notes.push(`${u.department}: Spent includes approved corrections to the report.`);
    if (u.released_minor > u.confirmed_minor)
      notes.push(`${u.department}: some money given is not yet confirmed as received by staff.`);
    for (const v of u.variances)
      if (v.flagged && !v.note)
        notes.push(`${u.department}: ${v.category} differs from the budget and has no reason yet.`);
  }
  return notes;
}
