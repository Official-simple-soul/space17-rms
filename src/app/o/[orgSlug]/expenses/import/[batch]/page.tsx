import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui/surface";
import { ImportChecklist } from "@/features/expenses/components/expense-import";
import { getImportBatch } from "@/features/expenses/repository";
import { getOrganisation } from "@/features/organisations/repository";
import { getOrganisationContext } from "@/lib/auth/session";

export const metadata: Metadata = { title: "Add receipts" };

export default async function ImportedExpensesPage({
  params,
}: PageProps<"/o/[orgSlug]/expenses/import/[batch]">) {
  const { orgSlug, batch } = await params;
  const { organisation } = await getOrganisationContext(orgSlug);
  const [rows, details] = await Promise.all([
    getImportBatch(organisation.id, batch),
    getOrganisation(organisation.id),
  ]);
  if (!rows.length) notFound();
  const base = `/o/${orgSlug}/expenses`;
  return (
    <>
      <Link href={base} className="text-muted mb-4 inline-block text-sm font-medium">
        ← Expenses
      </Link>
      <PageHeader
        title="Add receipts and send"
        description="These are saved as drafts. Add a photo of each receipt, then send them to your head of department."
      />
      <ImportChecklist
        orgId={organisation.id}
        batch={batch}
        base={base}
        currency={details.currency}
        rows={rows}
      />
    </>
  );
}
