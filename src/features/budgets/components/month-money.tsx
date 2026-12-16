import { FileArchive } from "lucide-react";
import Link from "next/link";
import { DownloadLink } from "@/components/ui/download-link";
import { Badge, Card, Notice } from "@/components/ui/surface";
import { formatMoney, formatMonth } from "@/lib/format";
import { cn } from "@/lib/utils";
import { reportStatusOf, settled, spentOf, type MonthReport } from "../month-report";

/** Each unit's money for the month, and the report for the funder. */
export function MonthMoney({ slug, report }: { slug: string; report: MonthReport }) {
  if (!report.units.length) return null;
  const money = (minor: number) => formatMoney(minor, report.currency);
  const open = report.units.filter((u) => !settled(u)).length;
  const unexplained = report.units.reduce(
    (n, u) => n + u.variances.filter((v) => v.flagged && !v.note).length,
    0,
  );
  const sum = (pick: (u: MonthReport["units"][number]) => number) =>
    report.units.reduce((n, u) => n + pick(u), 0);
  return (
    <Card className="p-0" id="money">
      <div className="border-line flex flex-wrap items-start justify-between gap-4 border-b p-6">
        <div>
          <h2 className="font-semibold">Money and monthly report</h2>
          <p className="text-muted mt-1 max-w-xl text-sm">
            What each unit was given and spent in {formatMonth(report.month)}. What&apos;s left is
            carried into next month.
          </p>
        </div>
        <DownloadLink href={`/o/${slug}/budget/report?month=${report.month}`} icon={FileArchive}>
          Download report (zip)
        </DownloadLink>
      </div>
      {(open > 0 || unexplained > 0) && (
        <div className="border-line border-b px-6 py-4">
          <Notice>
            {open > 0 &&
              `${open} ${open === 1 ? "unit's report isn't" : "units' reports aren't"} approved yet. `}
            {unexplained > 0 &&
              `${unexplained} budget ${unexplained === 1 ? "line has" : "lines have"} no reason for being over or under. `}
            You can still download it; the Notes sheet lists what&apos;s outstanding.
          </Notice>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-sm" data-testid="month-money">
          <caption className="sr-only">Money by unit</caption>
          <thead className="border-line text-muted border-b text-left text-xs">
            <tr>
              <th className="px-5 py-3 font-medium">Unit</th>
              <th className="px-5 text-right font-medium">Brought forward</th>
              <th className="px-5 text-right font-medium">Given</th>
              <th className="px-5 text-right font-medium">Spent</th>
              <th className="hidden px-5 text-right font-medium md:table-cell">Given back</th>
              <th className="px-5 text-right font-medium">Carried forward</th>
              <th className="px-5 font-medium">Report</th>
            </tr>
          </thead>
          <tbody className="divide-line divide-y">
            {report.units.map((u) => (
              <tr key={u.department}>
                <td className="px-5 py-3.5 font-medium">{u.department}</td>
                <td className="px-5 text-right tabular-nums">{money(u.brought_forward_minor)}</td>
                <td className="px-5 text-right tabular-nums">{money(u.released_minor)}</td>
                <td className="px-5 text-right tabular-nums">{money(spentOf(u))}</td>
                <td className="hidden px-5 text-right tabular-nums md:table-cell">
                  {money(u.given_back_minor)}
                </td>
                <td
                  className={cn(
                    "px-5 text-right font-medium tabular-nums",
                    u.carried_forward_minor < 0 && "text-brand-strong",
                  )}
                >
                  {money(u.carried_forward_minor)}
                </td>
                <td className="px-5">
                  {u.report ? (
                    <Link href={`/o/${slug}/reports/${u.report.id}`} className="hover:underline">
                      <Badge tone={settled(u) ? "solid" : "neutral"}>{reportStatusOf(u)}</Badge>
                    </Link>
                  ) : (
                    <Badge tone="alert">{reportStatusOf(u)}</Badge>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-line border-t font-semibold">
            <tr>
              <td className="px-5 py-3.5">All units</td>
              <td className="px-5 text-right tabular-nums">
                {money(sum((u) => u.brought_forward_minor))}
              </td>
              <td className="px-5 text-right tabular-nums">
                {money(sum((u) => u.released_minor))}
              </td>
              <td className="px-5 text-right tabular-nums">{money(sum(spentOf))}</td>
              <td className="hidden px-5 text-right tabular-nums md:table-cell">
                {money(sum((u) => u.given_back_minor))}
              </td>
              <td className="px-5 text-right tabular-nums">
                {money(sum((u) => u.carried_forward_minor))}
              </td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
    </Card>
  );
}
