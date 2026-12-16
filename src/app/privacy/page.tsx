import type { Metadata } from "next";
import Link from "next/link";
import { Logo } from "@/components/layout/logo";
import { PRIVACY_EMAIL } from "@/config/constants";

export const metadata: Metadata = {
  title: "Privacy",
  description: "How space17 RMS collects, uses and protects personal information.",
};

const UPDATED = "30 November 2026";

type Section = { title: string; body: React.ReactNode };

const SECTIONS: Section[] = [
  {
    title: "Who we are",
    body: (
      <>
        <p>
          space17 RMS is a request management system run by space17 for organisations such as NGOs.
          Each organisation decides who it invites and what its records are for. It is the data
          controller for its people&apos;s information. space17 stores and handles that information
          on the organisation&apos;s behalf, as its data processor, under the Nigeria Data
          Protection Act 2023.
        </p>
        <p>
          If you have a question about your organisation&apos;s records, ask your
          organisation&apos;s admin first. You can also contact us at the address at the end of this
          page.
        </p>
      </>
    ),
  },
  {
    title: "What we collect",
    body: (
      <ul>
        <li>
          <strong>Your account:</strong> your name, email address, and phone number if you add one.
          Your password is stored only as a secure hash, never in readable form.
        </li>
        <li>
          <strong>Sign-in security:</strong> your two-step verification setup and recovery codes
          (stored as hashes), and the times you sign in.
        </li>
        <li>
          <strong>Your work in the system:</strong> requests, approvals, comments, payments,
          expenses, receipts and photos you upload, and monthly reports.
        </li>
        <li>
          <strong>Bank details</strong>, if you add them, so your organisation can repay you.
        </li>
        <li>
          <strong>An activity history:</strong> a record of who did what and when, so money can be
          accounted for.
        </li>
        <li>
          <strong>Technical information:</strong> your IP address and browser details, used only to
          keep the service secure and to stop misuse.
        </li>
      </ul>
    ),
  },
  {
    title: "Why we use it",
    body: (
      <>
        <ul>
          <li>
            To run the system: send requests to the right approver, record payments and spending,
            and produce reports.
          </li>
          <li>To keep accounts and records secure, and to detect and stop misuse.</li>
          <li>To send you emails about your work, such as invitations, approvals and reminders.</li>
          <li>To keep financial records that your organisation is required to keep.</li>
        </ul>
        <p>
          We do not sell your information, use it for advertising, or send you marketing emails.
        </p>
      </>
    ),
  },
  {
    title: "Who can see it",
    body: (
      <ul>
        <li>
          <strong>People in your organisation,</strong> according to their role. For example, an
          approver sees the requests sent to them, and finance staff see the payments they handle.
          Other organisations can never see your organisation&apos;s records.
        </li>
        <li>
          <strong>Bank details</strong> stay hidden until someone allowed to pay you reveals them,
          and every reveal is recorded.
        </li>
        <li>
          <strong>space17</strong> looks at records only when needed to support your organisation,
          fix a problem or keep the service secure.
        </li>
      </ul>
    ),
  },
  {
    title: "Service providers and where your data is stored",
    body: (
      <>
        <p>We use these providers to run the service. Each one only handles what it needs:</p>
        <ul>
          <li>
            <strong>Supabase:</strong> the database, sign-in and file storage, hosted in Europe.
          </li>
          <li>
            <strong>Hostinger:</strong> runs the website.
          </li>
          <li>
            <strong>Resend:</strong> sends the system&apos;s emails, from Europe.
          </li>
          <li>
            <strong>Cloudflare Turnstile:</strong> checks that the public sign-up and join forms are
            used by people, not bots.
          </li>
        </ul>
        <p>
          This means your information is stored and processed outside Nigeria. We choose providers
          that protect personal data to a standard the Nigeria Data Protection Act accepts, and we
          use their security features to keep it safe.
        </p>
      </>
    ),
  },
  {
    title: "Cookies",
    body: (
      <p>
        We use only the cookies the service needs: one keeps you signed in, and others remember the
        last organisation you opened and whether you prefer lists or cards. Your light or dark theme
        is saved on your own device. We do not use advertising or tracking cookies, or analytics.
      </p>
    ),
  },
  {
    title: "How long we keep it",
    body: (
      <ul>
        <li>We keep your information while your organisation uses space17 RMS.</li>
        <li>
          Financial records, such as payments, expenses and receipts, are kept for as long as the
          law and your organisation&apos;s policy require, commonly six years.
        </li>
        <li>
          If you leave your organisation, your access ends. Records of work you did stay with the
          organisation, because they are part of its accounts.
        </li>
        <li>
          If an organisation stops using space17 RMS, we delete its records when it asks us to,
          except anything the law requires us to keep.
        </li>
      </ul>
    ),
  },
  {
    title: "Children",
    body: (
      <p>
        Organisations may invite people under 18 only with the consent of a parent or guardian,
        which the organisation arranges and keeps a record of. If you are under 18, please make sure
        a parent or guardian knows you use this service.
      </p>
    ),
  },
  {
    title: "How we protect it",
    body: (
      <ul>
        <li>All traffic is encrypted, and stored files are private.</li>
        <li>Access rules in the database decide what each person can see, not just the screens.</li>
        <li>Organisation admins and finance must use two-step verification.</li>
        <li>Important actions are recorded in an activity history that cannot be edited.</li>
      </ul>
    ),
  },
  {
    title: "Your rights",
    body: (
      <>
        <p>Under the Nigeria Data Protection Act 2023, you can ask to:</p>
        <ul>
          <li>get a copy of the personal information held about you;</li>
          <li>correct information that is wrong;</li>
          <li>delete information, unless it has to be kept, such as financial records;</li>
          <li>object to or limit how it is used;</li>
          <li>receive your information in a common format to take elsewhere.</li>
        </ul>
        <p>
          You can update your name and phone number on your Account page at any time. For anything
          else, ask your organisation&apos;s admin, or email us. We will reply within 30 days. If
          you are not satisfied, you can complain to the Nigeria Data Protection Commission.
        </p>
      </>
    ),
  },
  {
    title: "Changes to this notice",
    body: (
      <p>
        If we change this notice, we will update the date at the top. If a change affects how your
        information is used, we will tell your organisation&apos;s admins first.
      </p>
    ),
  },
  {
    title: "Contact us",
    body: (
      <p>
        Email <a href={`mailto:${PRIVACY_EMAIL}`}>{PRIVACY_EMAIL}</a> with &ldquo;Privacy&rdquo; in
        the subject line.
      </p>
    ),
  },
];

/** Public, so people can read it before they sign in or accept an invitation. */
export default function PrivacyPage() {
  return (
    <div className="min-h-dvh px-5 py-8 sm:px-10 sm:py-12">
      <div className="mx-auto max-w-2xl">
        <div className="flex items-center justify-between gap-4">
          <Logo />
          <Link href="/sign-in" className="text-muted hover:text-ink text-sm font-medium">
            Sign in
          </Link>
        </div>
        <article className="rounded-card glass animate-rise mt-10 border p-6 sm:p-10">
          <h1 className="text-3xl font-semibold tracking-tight">Privacy notice</h1>
          <p className="text-muted mt-2 text-sm">Last updated {UPDATED}</p>
          <p className="mt-6 leading-relaxed">
            This notice explains what personal information space17 RMS holds, why, who can see it,
            and the choices you have.
          </p>
          {SECTIONS.map((s) => (
            <section key={s.title} className="mt-9">
              <h2 className="text-lg font-semibold">{s.title}</h2>
              <div className="mt-3 space-y-3 leading-relaxed [&_a]:font-medium [&_a]:underline [&_a]:underline-offset-4 [&_li]:pl-1 [&_strong]:font-semibold [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-5">
                {s.body}
              </div>
            </section>
          ))}
        </article>
      </div>
    </div>
  );
}
