import "server-only";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { EVIDENCE, FUNDING, STATUSES as LINE_STATUSES } from "@/features/expenses/schema";
import { sheet, workbook } from "@/lib/export/xlsx";
import { formatDate, formatDateTime, formatMonth } from "@/lib/format";
import { money, plain, wrap } from "@/lib/pdf-text";
import { STATUSES, type ReportDetail } from "./schema";

const INK = rgb(0.04, 0.04, 0.04);
const MUTED = rgb(0.37, 0.37, 0.39);
const BRAND = rgb(0.64, 0.05, 0.1);
const LINE = rgb(0.88, 0.88, 0.9);

const approvedCorrections = (r: ReportDetail) =>
  r.adjustments.filter((a) => a.status === "approved");
const linesTotal = (r: ReportDetail) => r.lines.reduce((sum, l) => sum + l.total_minor, 0);
const title = (r: ReportDetail) => `${r.department.name}, ${formatMonth(r.month)}`;

/** The report as a workbook: a summary, its lines and any corrections. */
export function reportWorkbook(r: ReportDetail, org: string, by: string, timezone: string) {
  type Line = ReportDetail["lines"][number];
  type Correction = ReportDetail["adjustments"][number];
  const total = linesTotal(r);
  const summary: [string, string | number][] = [
    ["Organisation", org],
    ["Department", r.department.name],
    ["Month", formatMonth(r.month)],
    ["Report number", r.number ?? "Not numbered yet"],
    ["Status", STATUSES[r.status]],
    [
      "Sent by",
      r.submitted_by
        ? `${r.submitted_by}, ${formatDateTime(r.submitted_at!, timezone)}`
        : "Not sent",
    ],
    [
      "Decided by",
      r.decided_by ? `${r.decided_by}, ${formatDateTime(r.decided_at!, timezone)}` : "Not decided",
    ],
    ["Expenses", r.lines.length],
    [`Total (${r.currency})`, total / 100],
    [`Corrections (${r.currency})`, r.adjusted_minor / 100],
    [`Total after corrections (${r.currency})`, (total + r.adjusted_minor) / 100],
    ["Summary", r.summary || "None given"],
  ];
  return workbook(
    [
      sheet<[string, string | number]>({
        name: "Summary",
        rows: summary,
        columns: [
          { header: "", value: (s) => s[0], width: 30 },
          { header: "", value: (s) => s[1], width: 60 },
        ],
      }),
      sheet<Line>({
        name: "Expenses",
        rows: r.lines,
        columns: [
          { header: "Date", value: (l) => l.date, date: true },
          { header: "What it was for", value: (l) => l.description, width: 36 },
          { header: "Seller", value: (l) => l.seller },
          { header: "Category", value: (l) => l.category },
          { header: "Entered by", value: (l) => l.by },
          { header: `Amount (${r.currency})`, value: (l) => l.total_minor, money: true },
          { header: "Paid with", value: (l) => FUNDING[l.funding] },
          { header: "Receipt", value: (l) => EVIDENCE[l.evidence] },
          { header: "Status", value: (l) => LINE_STATUSES[l.status] },
        ],
      }),
      sheet<Correction>({
        name: "Corrections",
        rows: r.adjustments,
        columns: [
          { header: `Amount (${r.currency})`, value: (a) => a.amount_minor, money: true },
          { header: "Why", value: (a) => a.reason, width: 40 },
          { header: "Status", value: (a) => a.status },
          { header: "Proposed by", value: (a) => a.proposed_by },
          { header: "Decided by", value: (a) => a.decided_by },
        ],
      }),
    ],
    {
      title: `${org}: ${title(r)}`,
      lines: [
        ["Exported by", by],
        ["Exported at", formatDateTime(new Date(), timezone)],
      ],
    },
  );
}

/** A printable A4 copy of the report. */
export async function reportPdf(
  r: ReportDetail,
  org: string,
  by: string,
  timezone: string,
  logo: Uint8Array | null = null,
) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(plain(`${org} ${title(r)}`));
  pdf.setCreator("space17 RMS");
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const [W, H, M] = [595, 842, 40];
  let page: PDFPage = pdf.addPage([W, H]);
  let y = H - M;

  const text = (value: string, x: number, size: number, font: PDFFont = regular, color = INK) =>
    page.drawText(plain(value), { x, y, size, font, color });
  const right = (value: string, x: number, size: number, font: PDFFont = regular) =>
    page.drawText(plain(value), {
      x: x - font.widthOfTextAtSize(plain(value), size),
      y,
      size,
      font,
      color: INK,
    });
  const fit = (value: string, width: number, size: number) => {
    let s = plain(value);
    while (s.length > 1 && regular.widthOfTextAtSize(s, size) > width) s = `${s.slice(0, -2)}…`;
    return s.replace("…", "...");
  };
  const next = (space: number) => {
    if (y - space >= M + 20) return false;
    page = pdf.addPage([W, H]);
    y = H - M;
    return true;
  };

  // The organisation's logo, when it has one that can be read, sits beside its name.
  const image = logo && (await pdf.embedPng(logo).catch(() => null));
  if (image) {
    page.drawImage(image, { x: M, y: y - 12, width: 32, height: 32 });
    text(org, M + 42, 11, bold, BRAND);
    y -= 34;
  } else {
    text(org, M, 10, bold, BRAND);
    y -= 24;
  }
  text(`Monthly report: ${title(r)}`, M, 18, bold);
  y -= 18;
  text(`${r.number ?? "Not numbered yet"} · ${STATUSES[r.status]}`, M, 10, regular, MUTED);
  y -= 26;
  const facts: [string, string][] = [
    [
      "Sent by",
      r.submitted_by ? `${r.submitted_by}, ${formatDate(r.submitted_at!, timezone)}` : "Not sent",
    ],
    [
      "Decided by",
      r.decided_by ? `${r.decided_by}, ${formatDate(r.decided_at!, timezone)}` : "Not decided",
    ],
  ];
  for (const [k, v] of facts) {
    text(k, M, 9, regular, MUTED);
    text(v, M + 80, 9);
    y -= 14;
  }
  if (r.summary) {
    y -= 8;
    text("Summary", M, 9, bold);
    y -= 13;
    for (const line of wrap(r.summary, regular, 9, W - 2 * M)) {
      next(12);
      text(line, M, 9);
      y -= 12;
    }
  }

  const cols = [
    { label: "Date", x: M, w: 62 },
    { label: "What it was for", x: M + 64, w: 170 },
    { label: "Seller", x: M + 238, w: 100 },
    { label: "Category", x: M + 342, w: 70 },
    { label: "Receipt", x: M + 416, w: 50 },
  ];
  const header = () => {
    y -= 22;
    for (const c of cols) text(c.label, c.x, 8, bold, MUTED);
    right(`Amount (${r.currency})`, W - M, 8, bold);
    y -= 6;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.6, color: LINE });
    y -= 12;
  };
  header();
  for (const l of r.lines) {
    if (next(14)) header();
    text(formatDate(l.date, timezone), cols[0].x, 8);
    text(fit(l.description, cols[1].w, 8), cols[1].x, 8);
    text(fit(l.seller, cols[2].w, 8), cols[2].x, 8);
    text(fit(l.category ?? "", cols[3].w, 8), cols[3].x, 8);
    text(EVIDENCE[l.evidence], cols[4].x, 8);
    right(money(l.total_minor, r.currency).replace(`${r.currency} `, ""), W - M, 8);
    y -= 14;
  }
  if (!r.lines.length) {
    text("No expenses this month.", M, 9, regular, MUTED);
    y -= 14;
  }

  next(70);
  page.drawLine({
    start: { x: M, y: y + 6 },
    end: { x: W - M, y: y + 6 },
    thickness: 0.6,
    color: LINE,
  });
  y -= 8;
  const total = linesTotal(r);
  const totals: [string, number][] = [["Total", total]];
  if (approvedCorrections(r).length)
    totals.push(
      ["Corrections", r.adjusted_minor],
      ["Total after corrections", total + r.adjusted_minor],
    );
  for (const [k, v] of totals) {
    right(k, W - M - 110, 10, bold);
    right(money(v, r.currency), W - M, 10, bold);
    y -= 16;
  }

  const pages = pdf.getPages();
  pages.forEach((p, i) =>
    p.drawText(
      plain(
        `Exported by ${by}, ${formatDateTime(new Date(), timezone)} · Page ${i + 1} of ${pages.length}`,
      ),
      {
        x: M,
        y: 24,
        size: 7,
        font: regular,
        color: MUTED,
      },
    ),
  );
  return pdf.save();
}
