import type { Metadata } from "next";
import Link from "next/link";
import { CopyBox } from "@/components/ui/copy-box";
import { Card, Notice, PageHeader } from "@/components/ui/surface";
import { env } from "@/config/env";
import { OrganisationForm } from "@/features/organisations/components/forms";
import { getOrganisation } from "@/features/organisations/repository";
import { AiSettingsForm } from "@/features/receipts/components/ai-settings";
import { getAiSettings } from "@/features/receipts/repository";
import { DueDayForm } from "@/features/reports/components/due-day-form";
import { requireSection } from "@/lib/auth/access";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage({ params }: PageProps<"/o/[orgSlug]/settings">) {
  const { orgSlug } = await params;
  const { session, organisation } = await requireSection(orgSlug, "settings");
  const [details, ai] = await Promise.all([
    getOrganisation(organisation.id),
    getAiSettings(organisation.id),
  ]);
  return (
    <>
      <PageHeader title="Settings" description="Details used across your organisation." />
      <Card className="max-w-2xl space-y-5 p-6">
        {session.aal !== "aal2" && (
          <Notice>
            Two-step verification is needed to save changes.{" "}
            <Link href="/account" className="font-medium underline">
              Set it up
            </Link>
          </Notice>
        )}
        <OrganisationForm organisation={details} />
      </Card>
      <Card className="mt-6 max-w-2xl p-6">
        <CopyBox
          label="Your organisation's address"
          text={`${env.appUrl}/o/${orgSlug}`}
          hint="Share it with your team. Only people you've invited can sign in."
        />
      </Card>
      <Card className="mt-6 max-w-2xl p-6">
        <h2 className="mb-5 font-semibold">Reports</h2>
        <DueDayForm orgId={organisation.id} day={details.report_due_day} />
      </Card>
      {ai.can_manage && (
        <Card className="mt-6 max-w-2xl p-6">
          <h2 className="mb-3 font-semibold">AI help</h2>
          <AiSettingsForm
            orgId={organisation.id}
            enabled={ai.enabled}
            limit={ai.limit}
            used={ai.used}
            configured={ai.configured}
          />
        </Card>
      )}
    </>
  );
}
