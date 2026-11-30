import type { CookieOptionsWithName } from "@supabase/ssr";
import { env } from "@/config/env";

/**
 * Only the server reads the session, so its cookies are hidden from page scripts (HttpOnly) and sent only
 * over HTTPS in production.
 */
export const sessionCookies: CookieOptionsWithName = {
  httpOnly: true,
  sameSite: "lax",
  secure: env.appUrl.startsWith("https://"),
  path: "/",
};
