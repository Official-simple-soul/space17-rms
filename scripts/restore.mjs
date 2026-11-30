// Restores a backup made by scripts/backup.mjs into a NEW, empty Supabase project, following Supabase's
// migration guide, then puts every stored file back and checks it against the manifest.
// Usage: RESTORE_DB_URL=postgresql://... SUPABASE_URL=https://... SUPABASE_SECRET_KEY=... node scripts/restore.mjs backups/<time>
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";

const dir = process.argv[2];
const { RESTORE_DB_URL: db, SUPABASE_URL: url, SUPABASE_SECRET_KEY: key } = process.env;
if (!dir || !db || !url || !key)
  throw new Error(
    "Give the backup folder and set RESTORE_DB_URL, SUPABASE_URL and SUPABASE_SECRET_KEY.",
  );

execFileSync(
  "psql",
  [
    "--single-transaction",
    "--variable",
    "ON_ERROR_STOP=1",
    "--quiet",
    "--file",
    join(dir, "roles.sql"),
    "--file",
    join(dir, "schema.sql"),
    "--command",
    "SET session_replication_role = replica",
    "--file",
    join(dir, "data.sql"),
    "--dbname",
    db,
  ],
  { stdio: "inherit" },
);
console.log("Database restored.");

const { bucket, files } = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
const storage = createClient(url, key, { auth: { persistSession: false } }).storage.from(bucket);
for (const f of files) {
  const bytes = readFileSync(join(dir, "files", f.path));
  if (createHash("sha256").update(bytes).digest("hex") !== f.sha256)
    throw new Error(`${f.path} is damaged in the backup.`);
  const { error } = await storage.upload(f.path, bytes, { contentType: f.type, upsert: true });
  if (error) throw new Error(`Could not restore ${f.path}: ${error.message}`);
}
console.log(`Restored ${files.length} files.`);
