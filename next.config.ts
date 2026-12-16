import { networkInterfaces } from "node:os";
import type { NextConfig } from "next";
import { isLocalSupabase, LOCAL_STORAGE_PATH } from "./src/lib/files/local";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
/** This computer's own addresses, so a phone on the same network can open the development app. */
const ownAddresses = Object.values(networkInterfaces())
  .flatMap((list) => list ?? [])
  .filter((a) => a.family === "IPv4")
  .map((a) => a.address);

const isDev = process.env.NODE_ENV === "development";
/** Production is served over HTTPS; local and test builds are not. */
const secure = process.env.NEXT_PUBLIC_APP_URL?.startsWith("https://") ?? false;
const storage = supabaseUrl && !isLocalSupabase(supabaseUrl) ? new URL(supabaseUrl).origin : "";
/** Cloudflare Turnstile, the sign-up and join check, loads from here when it is turned on. */
const turnstile = "https://challenges.cloudflare.com";

// Next.js needs inline scripts without nonces; everything else is limited to this site, the file store
// (uploads and downloads go straight there with short-lived links) and the sign-in check.
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' ${turnstile}${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' blob: data: ${storage}`,
  "font-src 'self'",
  `connect-src 'self' ${storage}`,
  `frame-src ${turnstile} ${storage}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(secure ? ["upgrade-insecure-requests"] : []),
]
  .map((d) => d.replace(/\s+/g, " ").trim())
  .join("; ");

const nextConfig: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  poweredByHeader: false,
  // Loaded by Node as it is, not bundled: it uses Node's own crypto and http modules.
  serverExternalPackages: ["web-push"],
  // Development only. Local links and emails use 127.0.0.1; without this, pages opened there never
  // become interactive.
  allowedDevOrigins: ownAddresses,
  async rewrites() {
    return isLocalSupabase(supabaseUrl)
      ? [
          {
            source: `${LOCAL_STORAGE_PATH}/storage/v1/object/:path*`,
            destination: `${supabaseUrl}/storage/v1/object/:path*`,
          },
        ]
      : [];
  },
  turbopack: { rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } } },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          // Invitation links carry secrets in the URL, so never send a referrer off-site.
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "Permissions-Policy", value: "geolocation=(), microphone=(), payment=()" },
          { key: "Content-Security-Policy", value: csp },
          ...(secure
            ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]
            : []),
        ],
      },
      // Browsers check for a new service worker on every visit, so updates reach installed apps.
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
        ],
      },
    ];
  },
};

export default nextConfig;
