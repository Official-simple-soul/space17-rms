import { ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { ThemeChoice } from "@/components/theme/theme-toggle";
import { env } from "@/config/env";
import { PushSettings } from "@/features/app/components/push-settings";
import { Card, Notice, PageHeader } from "@/components/ui/surface";
import { ProfileForm } from "@/features/account/components/profile-form";
import { EnrolPanel, RecoveryCodes } from "@/features/auth/components/mfa-panel";
import { listMyOrganisations, recoveryCodesLeft, requireSession } from "@/lib/auth/session";

export const metadata: Metadata = { title: "Account" };

export default async function AccountPage() {
  const session = await requireSession();
  const organisations = (await listMyOrganisations()).filter((o) => o.isOpen);
  const codesLeft = session.aal === "aal2" ? await recoveryCodesLeft() : 0;
  return (
    <>
      <PageHeader title="Account" description="Your profile and sign-in security." />
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card className="p-6">
          <h2 className="mb-5 font-semibold">Profile</h2>
          <ProfileForm name={session.name} phone={session.phone} email={session.email} />
        </Card>
        <Card className="p-6">
          <h2 className="mb-5 font-semibold">Security</h2>
          {session.aal === "aal2" ? (
            <div className="space-y-6">
              <Notice>
                <span className="flex items-center gap-2">
                  <ShieldCheck className="size-4" aria-hidden />
                  Two-step verification is on.
                </span>
              </Notice>
              <section id="recovery" className="scroll-mt-24">
                <h3 className="mb-3 text-sm font-semibold">Recovery codes</h3>
                <RecoveryCodes left={codesLeft ?? 0} />
              </section>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-sm">
                Optional for most people. Organisation admins and finance are asked to set it up.
              </p>
              <EnrolPanel next="/account" />
            </div>
          )}
        </Card>
        {env.vapidPublicKey && (
          <Card className="p-6">
            <h2 className="mb-1 font-semibold">Notifications</h2>
            <p className="text-muted mb-4 text-sm">
              Alerts on this phone or computer when something needs you.
            </p>
            <PushSettings />
          </Card>
        )}
        <Card className="p-6">
          <h2 className="mb-1 font-semibold">Appearance</h2>
          <p className="text-muted mb-4 text-sm">Saved on this device.</p>
          <ThemeChoice />
        </Card>
        {organisations.length > 0 && (
          <Card className="p-6">
            <h2 className="mb-3 font-semibold">Bank details</h2>
            <ul className="divide-line divide-y text-sm">
              {organisations.map((o) => (
                <li key={o.id} className="flex items-center justify-between gap-3 py-3">
                  {o.name}
                  <Link href={`/o/${o.slug}/bank-details`} className="text-brand font-medium">
                    Manage<span className="sr-only"> for {o.name}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
      <p className="text-muted mt-8 text-center text-xs">
        <Link href="/privacy" className="hover:text-ink underline underline-offset-4">
          Privacy notice
        </Link>
      </p>
    </>
  );
}
