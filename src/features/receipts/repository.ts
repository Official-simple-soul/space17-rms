import "server-only";
import { aiConfigured } from "@/lib/ai/receipt-draft";
import { isId } from "@/lib/server-page";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { aiSettings, internalReceipt, receiptCheck, verifyToken } from "./schema";

export async function getInternalReceipt(id: string) {
  if (!isId(id)) return null;
  const { data, error } = await (await createClient()).rpc("get_internal_receipt", { p_id: id });
  if (error) return null;
  return internalReceipt.parse(data);
}

/** The public check behind the QR code. Runs on the server, which only reveals the agreed details. */
export async function checkReceipt(token: string) {
  if (!verifyToken.safeParse(token).success) return null;
  const { data, error } = await createAdminClient().rpc("verify_internal_receipt", {
    p_token: token,
  });
  if (error || !data) return null;
  return receiptCheck.parse(data);
}

/** Whether AI help is on for the organisation, and what this person may do with it. */
export async function getAiSettings(orgId: string) {
  const { data, error } = await (await createClient()).rpc("ai_settings", { p_org: orgId });
  if (error) throw new Error("Could not load AI settings");
  const settings = aiSettings.parse(data);
  const configured = aiConfigured();
  return { ...settings, configured, can_use: settings.can_use && configured };
}
