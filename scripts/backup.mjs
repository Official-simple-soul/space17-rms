// Backs up the database and every stored file into backups/<time>/. The folder holds personal data:
// keep it encrypted and off shared drives.
// Usage: BACKUP_DB_URL=postgresql://... SUPABASE_URL=https://... SUPABASE_SECRET_KEY=... node scripts/backup.mjs
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createClient } from "@supabase/supabase-js";

const { BACKUP_DB_URL: db, SUPABASE_URL: url, SUPABASE_SECRET_KEY: key } = process.env;
if (!db || !url || !key)
  throw new Error("Set BACKUP_DB_URL, SUPABASE_URL and SUPABASE_SECRET_KEY.");
const BUCKET = "attachments";
const out = join("backups", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(join(out, "files"), { recursive: true });

// Supabase's own dump runs pg_dump at the server's version, in the format its restore guide expects.
const dump = (file, ...flags) =>
  execFileSync(
    "pnpm",
    ["-s", "supabase", "db", "dump", "--db-url", db, "-f", join(out, file), ...flags],
    {
      stdio: ["ignore", "inherit", "inherit"],
    },
  );
dump("roles.sql", "--role-only");
dump("schema.sql");
// Supabase's own storage internals are rebuilt by the new project; only buckets and file records are ours.
const internal = [
  "storage.bucket_lifecycle_states",
  "storage.buckets_analytics",
  "storage.buckets_vectors",
  "storage.iceberg_namespaces",
  "storage.iceberg_tables",
  "storage.lifecycle_abandoned_artifacts",
  "storage.migrations",
  "storage.s3_multipart_uploads",
  "storage.s3_multipart_uploads_parts",
  "storage.vector_indexes",
];
dump("data.sql", "--data-only", "--use-copy", ...internal.flatMap((t) => ["-x", t]));

const storage = createClient(url, key, { auth: { persistSession: false } }).storage.from(BUCKET);
async function list(prefix = "") {
  const files = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await storage.list(prefix, { limit: 1000, offset });
    if (error) throw new Error(`Could not list ${prefix}: ${error.message}`);
    for (const item of data) {
      const path = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.id) files.push(path);
      else files.push(...(await list(path)));
    }
    if (data.length < 1000) return files;
  }
}
const manifest = [];
for (const path of await list()) {
  const { data, error } = await storage.download(path);
  if (error) throw new Error(`Could not download ${path}: ${error.message}`);
  const bytes = Buffer.from(await data.arrayBuffer());
  mkdirSync(dirname(join(out, "files", path)), { recursive: true });
  writeFileSync(join(out, "files", path), bytes);
  manifest.push({
    path,
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    type: data.type,
  });
}
writeFileSync(
  join(out, "manifest.json"),
  JSON.stringify({ bucket: BUCKET, created: new Date().toISOString(), files: manifest }, null, 2),
);
console.log(`Backed up the database and ${manifest.length} files to ${out}`);
