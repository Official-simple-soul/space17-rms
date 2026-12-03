import { redirect } from "next/navigation";
import { getHomePath } from "@/lib/auth/home";
import { requireSession } from "@/lib/auth/session";

/** Where the installed app's shortcuts lead, inside the organisation last used. */
const SHORTCUTS: Record<string, string> = {
  "new-request": "/requests/new",
  notifications: "/notifications",
};

export default async function Home({ searchParams }: PageProps<"/">) {
  await requireSession();
  const home = await getHomePath();
  const go = (await searchParams).go;
  const shortcut = typeof go === "string" ? SHORTCUTS[go] : undefined;
  redirect(shortcut && home.startsWith("/o/") ? `${home}${shortcut}` : home);
}
