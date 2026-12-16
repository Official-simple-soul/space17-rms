import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Notice, PageHeader } from "@/components/ui/surface";
import { getOrganisation } from "@/features/organisations/repository";
import { RequestImport } from "@/features/requests/components/request-import";
import { getRequestOptions } from "@/features/requests/repository";
import { getOrganisationContext } from "@/lib/auth/session";

export const metadata: Metadata = { title: "Send requests from Excel" };

export default async function ImportRequestsPage({
  params,
}: PageProps<"/o/[orgSlug]/requests/import">) {
  const { orgSlug } = await params;
  const { organisation, can } = await getOrganisationContext(orgSlug);
  if (!can("requests.create")) notFound();
  const base = `/o/${orgSlug}/requests`;
  const [options, details] = await Promise.all([
    getRequestOptions(organisation.id),
    getOrganisation(organisation.id),
  ]);
  return (
    <>
      <Link href={base} className="text-muted mb-4 inline-block text-sm font-medium">
        ← Requests
      </Link>
      <PageHeader
        title="Send requests from Excel"
        description="Send many requests at once, such as the lines of a budget. Each one is approved and paid like any other request."
      />
      {options.departments.length ? (
        <RequestImport
          orgId={organisation.id}
          base={base}
          currency={details.currency}
          budget={options.budget}
        />
      ) : (
        <Notice>You can&apos;t send requests yet. Ask an admin to add you to a department.</Notice>
      )}
    </>
  );
}
