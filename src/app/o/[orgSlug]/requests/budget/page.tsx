import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Notice, PageHeader } from "@/components/ui/surface";
import { getOrganisation } from "@/features/organisations/repository";
import { RequestImport } from "@/features/requests/components/request-import";
import { getRequestOptions } from "@/features/requests/repository";
import { getOrganisationContext } from "@/lib/auth/session";

export const metadata: Metadata = { title: "Send monthly budget" };

export default async function BudgetUploadPage({
  params,
}: PageProps<"/o/[orgSlug]/requests/budget">) {
  const { orgSlug } = await params;
  const { organisation, can } = await getOrganisationContext(orgSlug);
  if (!can("requests.create")) notFound();
  const base = `/o/${orgSlug}/requests`;
  const [{ departments, ...options }, details] = await Promise.all([
    getRequestOptions(organisation.id),
    getOrganisation(organisation.id),
  ]);
  const units = departments.filter((d) => d.in_budget);
  return (
    <>
      <Link href={base} className="text-muted mb-4 inline-block text-sm font-medium">
        ← Requests
      </Link>
      <PageHeader
        title="Send monthly budget"
        description="Your unit's items for the month, in one sheet. Each item is approved like a request, and goes into the budget sent to the funder."
      />
      {units.length ? (
        <RequestImport
          orgId={organisation.id}
          base={base}
          currency={details.currency}
          budget={options.budget}
          kind="budget"
          units={units}
        />
      ) : (
        <Notice>You can&apos;t send a budget yet. Ask an admin to add you to a unit.</Notice>
      )}
    </>
  );
}
