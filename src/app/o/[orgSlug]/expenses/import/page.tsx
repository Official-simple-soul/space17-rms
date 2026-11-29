import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Notice, PageHeader } from "@/components/ui/surface";
import { ImportUpload } from "@/features/expenses/components/expense-import";
import { getImportChoices } from "@/features/expenses/repository";
import { getOrganisation } from "@/features/organisations/repository";
import { getOrganisationContext } from "@/lib/auth/session";

export const metadata: Metadata = { title: "Add from Excel" };

export default async function ImportExpensesPage({
  params,
}: PageProps<"/o/[orgSlug]/expenses/import">) {
  const { orgSlug } = await params;
  const { organisation, can } = await getOrganisationContext(orgSlug);
  if (!can("expenses.create")) notFound();
  const base = `/o/${orgSlug}/expenses`;
  const [choices, details] = await Promise.all([
    getImportChoices(organisation.id),
    getOrganisation(organisation.id),
  ]);
  return (
    <>
      <Link href={base} className="text-muted mb-4 inline-block text-sm font-medium">
        ← Expenses
      </Link>
      <PageHeader
        title="Add from Excel"
        description="Add many expenses at once. They're saved as drafts, then you add receipts and send them to your head."
      />
      {choices.departments.length && choices.categories.length ? (
        <ImportUpload orgId={organisation.id} base={base} currency={details.currency} />
      ) : (
        <Notice>
          You can&apos;t add expenses yet. Ask an admin to add you to a department and set up
          expense categories.
        </Notice>
      )}
    </>
  );
}
