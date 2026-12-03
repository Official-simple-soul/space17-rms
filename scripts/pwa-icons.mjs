// Draws the app icons from the space17 mark. Run again only if the mark changes:
//   node scripts/pwa-icons.mjs
// Writes public/icons/*.png (installed app and notifications) and src/app/apple-icon.png (iPhone home screen).
import { chromium } from "@playwright/test";

const INK = "#0a0a0a";
const RED = "#a30d1a";
/** The mark on a 32 × 32 grid, as in src/app/icon.svg. */
const mark = (white = "#fff", red = RED) =>
  `<rect x="8" y="8" width="7" height="16" rx="2" fill="${white}"/>` +
  `<rect x="18" y="8" width="6" height="6" rx="2" fill="${red}"/>` +
  `<rect x="18" y="17" width="6" height="7" rx="2" fill="${white}"/>`;

/** `scale` sizes the mark within the square; `radius` rounds the square (0 for platforms that round it). */
const svg = ({ radius = 0, scale = 1, background = INK, white, red }) => {
  const offset = 16 - 16 * scale;
  const tile = background ? `<rect width="32" height="32" rx="${radius}" fill="${background}"/>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${tile}<g transform="translate(${offset} ${offset}) scale(${scale})">${mark(white, red)}</g></svg>`;
};

const icons = [
  // Android, desktop and the install dialog: a rounded tile.
  { file: "public/icons/icon-192.png", size: 192, svg: svg({ radius: 7 }) },
  { file: "public/icons/icon-512.png", size: 512, svg: svg({ radius: 7 }) },
  // Android launchers crop to their own shape; the mark stays inside the central safe circle.
  { file: "public/icons/maskable-512.png", size: 512, svg: svg({ scale: 0.8 }) },
  // iPhone rounds the corners itself and shows transparency as black.
  { file: "src/app/apple-icon.png", size: 180, svg: svg({ scale: 0.9 }) },
  // Android's status bar shows notification badges as a white silhouette.
  { file: "public/icons/badge-96.png", size: 96, svg: svg({ background: null, scale: 1.7, red: "#fff" }) },
];

const browser = await chromium.launch();
const page = await browser.newPage();
for (const icon of icons) {
  await page.setViewportSize({ width: icon.size, height: icon.size });
  await page.setContent(
    `<style>html,body{margin:0;background:transparent}svg{display:block;width:${icon.size}px;height:${icon.size}px}</style>${icon.svg}`,
  );
  await page.screenshot({ path: icon.file, omitBackground: true });
  console.log(`${icon.file} (${icon.size}px)`);
}
await browser.close();
