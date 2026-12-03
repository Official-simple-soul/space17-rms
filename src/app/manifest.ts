import type { MetadataRoute } from "next";

/** Lets people install space17 RMS on a phone or computer and open it like any other app. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "space17 RMS",
    short_name: "space17 RMS",
    description: "Requests, approvals, payments and expense reports in one place.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#f6f4f4",
    theme_color: "#f6f4f4",
    lang: "en-GB",
    dir: "ltr",
    categories: ["business", "productivity", "finance"],
    prefer_related_applications: false,
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    // Press and hold the app icon. Each opens in the organisation last used.
    shortcuts: [
      {
        name: "Ask for something",
        short_name: "New request",
        url: "/?go=new-request",
        icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
      },
      {
        name: "Notifications",
        url: "/?go=notifications",
        icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
      },
    ],
  };
}
