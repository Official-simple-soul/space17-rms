// Tailwind for the Webpack production build. Development keeps the faster Turbopack loader in next.config.ts.
const config = { plugins: { "@tailwindcss/postcss": {} } };
export default config;
