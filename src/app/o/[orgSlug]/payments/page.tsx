import { Table } from "lucide-react";
import type { Metadata } from "next";
import { DownloadLink, queryString } from "@/components/ui/download-link";
import { PageHeader } from "@/components/ui/surface";
import { LinkTabs } from "@/components/ui/tabs";
import { listDepartments } from "@/features/departments/repository";
import { getOrganisation } from "@/features/organisations/repository";
import { PaymentsView, RepayableView } from "@/features/payments/components/payments-view";
import { BudgetReleaseView, PayableView } from "@/features/payments/components/release-views";
import {
  listPayable,
  listPayments,
  listReleaseBudgets,
  listRepayable,
} from "@/features/payments/repository";
import { todayIn } from "@/lib/format";
import { requireSection } from "@/lib/auth/access";
import { getListView } from "@/lib/list-view";

export const metadata: Metadata = { title: "Payments" };

export default async function PaymentsPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/payments">) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const { organisation, can } = await requireSection(orgSlug, "payments");
  const tab = ["history", "repay", "budget"].includes(String(query.tab))
    ? String(query.tab)
    : "due";
  const [details, departments, view, budgets] = await Promise.all([
    getOrganisation(organisation.id),
    listDepartments(organisation.id),
    getListView(),
    tab === "due" || tab === "budget" ? listReleaseBudgets(organisation.id) : [],
  ]);
  const shared = { view, base: `/o/${orgSlug}`, currency: details.currency };
  const release = { orgId: organisation.id, today: todayIn(details.timezone) };
  return (
    <>
      <PageHeader
        title="Payments"
        description="Release funds for approved requests to their approvers, and repay people who spent their own."
        action={
          tab === "history" &&
          can("exports.create") && (
            <DownloadLink href={`/o/${orgSlug}/payments/export${queryString(query)}`} icon={Table}>
              Export to Excel
            </DownloadLink>
          )
        }
      />
      <LinkTabs
        label="Payment lists"
        base={`/o/${orgSlug}/payments`}
        current={tab}
        tabs={[
          { id: "due", label: "Approved" },
          { id: "budget", label: "By budget" },
          { id: "repay", label: "Pay back" },
          { id: "history", label: "History" },
        ]}
      />
      {tab === "budget" ? (
        <BudgetReleaseView
          budgets={budgets}
          base={shared.base}
          currency={details.currency}
          {...release}
        />
      ) : tab === "history" ? (
        <PaymentsView key="history" {...shared} {...await listPayments(organisation.id, query)} />
      ) : tab === "repay" ? (
        <RepayableView
          key="repay"
          {...shared}
          {...await listRepayable(organisation.id, query)}
          departments={departments}
        />
      ) : (
        <PayableView
          key="due"
          {...shared}
          {...release}
          {...await listPayable(organisation.id, query)}
          departments={departments}
          months={[...new Set(budgets.map((b) => b.month))]}
        />
      )}
    </>
  );
}
