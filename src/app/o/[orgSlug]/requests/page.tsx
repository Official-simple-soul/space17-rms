import { FileSpreadsheet, Plus, Wallet } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { buttonStyles } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/surface";
import { LinkTabs } from "@/components/ui/tabs";
import { listDepartments } from "@/features/departments/repository";
import { getOrganisation } from "@/features/organisations/repository";
import { RequestsView } from "@/features/requests/components/requests-view";
import { countWaiting, listRequests } from "@/features/requests/repository";
import { requireSection } from "@/lib/auth/access";
import { getListView } from "@/lib/list-view";

export const metadata: Metadata = { title: "Requests" };

export default async function RequestsPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/requests">) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const { organisation, permissions, can } = await requireSection(orgSlug, "requests");
  const seesMore = permissions.some(
    (p) => p.permission_key === "requests.view" && p.scope !== "own",
  );
  const creates = can("requests.create");
  const waiting = seesMore ? await countWaiting(organisation.id) : 0;
  const tabs = [
    ...(creates ? [{ id: "mine", label: "My requests" }] : []),
    ...(seesMore ? [{ id: "all", label: "All requests", badge: waiting }] : []),
  ] as { id: "mine" | "all"; label: string; badge?: number }[];
  const base = `/o/${orgSlug}/requests`;
  const mode = tabs.find((t) => t.id === query.tab)?.id ?? tabs[0]?.id ?? "mine";
  const [requests, departments, details, view] = await Promise.all([
    listRequests(organisation.id, mode, query),
    listDepartments(organisation.id),
    getOrganisation(organisation.id),
    getListView(),
  ]);
  return (
    <>
      <PageHeader
        title="Requests"
        description="Ask for what you need and follow its progress."
        action={
          creates && (
            <div className="flex flex-wrap gap-2">
              <Link href={`${base}/budget`} className={buttonStyles({ variant: "outline" })}>
                <Wallet className="size-4" aria-hidden />
                Send monthly budget
              </Link>
              <Link href={`${base}/import`} className={buttonStyles({ variant: "outline" })}>
                <FileSpreadsheet className="size-4" aria-hidden />
                Add bulk requests
              </Link>
              <Link href={`${base}/new`} className={buttonStyles({ variant: "brand" })}>
                <Plus className="size-4" aria-hidden />
                New request
              </Link>
            </div>
          )
        }
      />
      {tabs.length > 1 && <LinkTabs label="Request lists" base={base} current={mode} tabs={tabs} />}
      <RequestsView
        orgId={organisation.id}
        key={mode}
        mode={mode}
        {...requests}
        view={view}
        base={base}
        currency={details.currency}
        now={new Date().toISOString()}
        departments={departments}
      />
    </>
  );
}
