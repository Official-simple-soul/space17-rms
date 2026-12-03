import "server-only";
import { z } from "zod";

export function serverEnv() {
  return z
    .object({ SUPABASE_SECRET_KEY: z.string().min(1) })
    .parse({ SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY });
}

/** The keys that sign push notifications, or null while push is turned off. */
export function pushKeys() {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) return null;
  return { publicKey, privateKey };
}
