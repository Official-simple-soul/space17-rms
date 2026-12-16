import { AppShell } from "@/components/layout/app-shell";
import type { NavItem } from "@/components/layout/nav-links";
import { OrgMenu } from "@/components/layout/org-menu";
import { getMyWork } from "@/features/requests/repository";
import { getMyBankAccount } from "@/features/bank/repository";
import { asksForBank, opens } from "@/lib/auth/access";
import { getOrganisationContext } from "@/lib/auth/session";

export default async function OrganisationLayout({
  children,
  params,
}: LayoutProps<"/o/[orgSlug]">) {
  const { orgSlug } = await params;
  const context = await getOrganisationContext(orgSlug);
  const { session, organisation, organisations, can } = context;
  const bank = asksForBank(context);
  const [work, account] = await Promise.all([
    getMyWork(organisation.id),
    bank ? getMyBankAccount(organisation.id) : null,
  ]);
  const base = `/o/${orgSlug}`;
  const items: NavItem[] = [{ href: base, label: "Dashboard", icon: "dashboard", exact: true }];
  if (opens(can, "requests"))
    items.push({ href: `${base}/requests`, label: "Requests", icon: "requests" });
  if (opens(can, "expenses"))
    items.push({
      href: `${base}/expenses`,
      label: "Expenses",
      icon: "expenses",
      count: work.expenses_waiting,
    });
  if (opens(can, "approvals"))
    items.push({
      href: `${base}/approvals`,
      label: "Approvals",
      icon: "approvals",
      count: work.approvals,
    });
  if (opens(can, "payments"))
    items.push({
      href: `${base}/payments`,
      label: "Payments",
      icon: "payments",
      count: work.to_pay,
    });
  if (opens(can, "budget")) items.push({ href: `${base}/budget`, label: "Budget", icon: "budget" });
  if (opens(can, "reports"))
    items.push({
      href: `${base}/reports`,
      label: "Reports",
      icon: "reports",
      count: work.reports_due,
    });
  if (opens(can, "spending"))
    items.push({ href: `${base}/spending`, label: "Spending", icon: "spending" });
  items.push({
    href: `${base}/notifications`,
    label: "Notifications",
    icon: "notifications",
    count: work.unread,
  });
  if (bank)
    items.push({
      href: `${base}/bank-details`,
      label: "Bank details",
      icon: "bank",
      flag: account ? undefined : "needed so you can be paid",
    });
  if (opens(can, "members"))
    items.push({
      href: `${base}/members`,
      label: "People",
      icon: "members",
      count: work.join_requests,
    });
  if (opens(can, "departments"))
    items.push({ href: `${base}/departments`, label: "Departments", icon: "departments" });
  if (opens(can, "roles")) items.push({ href: `${base}/roles`, label: "Roles", icon: "roles" });
  if (opens(can, "configuration"))
    items.push({ href: `${base}/configuration`, label: "Categories", icon: "configuration" });
  if (opens(can, "settings"))
    items.push({ href: `${base}/settings`, label: "Settings", icon: "settings" });
  if (opens(can, "audit")) items.push({ href: `${base}/audit`, label: "Audit log", icon: "audit" });
  if (session.isPlatformAdmin)
    items.push({ href: "/platform", label: "Platform", icon: "platform" });
  return (
    <AppShell
      items={items}
      name={session.name}
      email={session.email}
      brand={{
        sidebar: <OrgMenu current={organisation} organisations={organisations} inverse />,
        header: <OrgMenu current={organisation} organisations={organisations} />,
      }}
    >
      {children}
    </AppShell>
  );
}
