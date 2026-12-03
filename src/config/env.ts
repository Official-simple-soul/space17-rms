import { z } from "zod";

const schema = z.object({
  appUrl: z.url(),
  supabaseUrl: z.url(),
  supabaseKey: z.string().min(1),
  /** Push notifications are off until both VAPID keys are set. */
  vapidPublicKey: z.string().min(80).optional().catch(undefined),
});

/** Public values must be referenced by full name so Next.js can inline them. */
export const env = schema.parse({
  appUrl: process.env.NEXT_PUBLIC_APP_URL,
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
  supabaseKey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  vapidPublicKey: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || undefined,
});
