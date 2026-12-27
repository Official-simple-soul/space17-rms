import type { Metadata } from "next";
import { PageHeader } from "@/components/ui/surface";
import { LinkTabs } from "@/components/ui/tabs";
import { BudgetView } from "@/features/budgets/components/budget-view";
import { MonthMoney } from "@/features/budgets/components/month-money";
import { getBudget, getMonthReport } from "@/features/budgets/repository";
import { getOrganisation } from "@/features/organisations/repository";
import { requireSection } from "@/lib/auth/access";
import { formatMonth } from "@/lib/format";
import { text } from "@/lib/server-page";

export const metadata: Metadata = { title: "Budget" };

export default async function BudgetPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/budget">) {
  const { orgSlug } = await params;
  const { organisation } = await requireSection(orgSlug, "budget");
  const wanted = text((await searchParams).month);
  const month = wanted && /^\d{4}-\d{2}-01$/.test(wanted) ? wanted : null;
  const [budget, details] = await Promise.all([
    getBudget(organisation.id, month),
    getOrganisation(organisation.id),
  ]);
  const report = await getMonthReport(organisation.id, budget.month);
  const base = `/o/${orgSlug}/budget`;
  return (
    <>
      <PageHeader
        title="Budget"
        description="What each unit sent through Send monthly budget. Other requests are not included. Download the Excel file, send it from your email, then mark it as sent here."
      />
      <LinkTabs
        label="Months"
        current={budget.month}
        tabs={budget.months.map((m) => ({
          id: m.month,
          label: `${formatMonth(m.month)}${m.sent ? " · Sent" : ""}`,
          href: `${base}?month=${m.month}`,
        }))}
      />
      <div className="space-y-6">
        <BudgetView
          orgId={organisation.id}
          slug={orgSlug}
          budget={budget}
          timezone={details.timezone}
        />
        <MonthMoney slug={orgSlug} report={report} />
      </div>
    </>
  );
}
