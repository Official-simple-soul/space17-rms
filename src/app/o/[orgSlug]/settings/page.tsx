import type { Metadata } from "next";
import { CopyBox } from "@/components/ui/copy-box";
import { BudgetSettingsForm } from "@/features/budgets/components/budget-settings-form";
import { Card, PageHeader } from "@/components/ui/surface";
import { LinkTabs } from "@/components/ui/tabs";
import { env } from "@/config/env";
import { OrganisationForm } from "@/features/organisations/components/forms";
import { LogoForm } from "@/features/organisations/components/logo-form";
import { getOrganisation } from "@/features/organisations/repository";
import { DueDayForm } from "@/features/reports/components/due-day-form";
import { ReceiptRuleForm } from "@/features/reports/components/receipt-rule-form";
import { requireSection } from "@/lib/auth/access";

export const metadata: Metadata = { title: "Settings" };

/** One tab per area, so each can grow without making the page long. */
const TABS = [
  { id: "organisation", label: "Organisation" },
  { id: "budgets", label: "Budgets" },
  { id: "reports", label: "Reports" },
  { id: "receipts", label: "Receipts" },
] as const;
type Tab = (typeof TABS)[number]["id"];

export default async function SettingsPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/settings">) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const { organisation } = await requireSection(orgSlug, "settings");
  const details = await getOrganisation(organisation.id);
  const tab: Tab = TABS.find((t) => t.id === query.tab)?.id ?? "organisation";
  return (
    <>
      <PageHeader title="Settings" description="Details used across your organisation." />
      <LinkTabs label="Settings" base={`/o/${orgSlug}/settings`} current={tab} tabs={[...TABS]} />
      <div className="max-w-2xl space-y-6">
        {tab === "organisation" && (
          <>
            <Card className="p-6">
              <h2 className="mb-5 font-semibold">Details</h2>
              <OrganisationForm organisation={details} />
            </Card>
            <Card className="p-6">
              <LogoForm org={details} />
            </Card>
            <Card className="p-6">
              <CopyBox
                label="Your organisation's address"
                text={`${env.appUrl}/o/${orgSlug}`}
                hint="Share it with your team. Only people you've invited can sign in."
              />
            </Card>
          </>
        )}
        {tab === "budgets" && (
          <Card className="p-6">
            <h2 className="mb-5 font-semibold">Monthly budgets</h2>
            <BudgetSettingsForm
              orgId={organisation.id}
              day={details.budget_due_day}
              variance={details.variance_pct}
            />
          </Card>
        )}
        {tab === "reports" && (
          <Card className="p-6">
            <h2 className="mb-5 font-semibold">Monthly reports</h2>
            <DueDayForm orgId={organisation.id} day={details.report_due_day} />
          </Card>
        )}
        {tab === "receipts" && (
          <Card className="p-6">
            <h2 className="mb-5 font-semibold">When a receipt is required</h2>
            <ReceiptRuleForm orgId={organisation.id} minor={details.receipt_required_from_minor} />
          </Card>
        )}
      </div>
    </>
  );
}
