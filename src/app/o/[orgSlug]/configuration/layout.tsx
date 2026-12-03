import { requireSection } from "@/lib/auth/access";

export default async function ConfigurationLayout({
  children,
  params,
}: LayoutProps<"/o/[orgSlug]/configuration">) {
  await requireSection((await params).orgSlug, "configuration");
  return children;
}
