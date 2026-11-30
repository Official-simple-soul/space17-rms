"use server";

import { CAPTCHA_FAILED, passedCaptcha } from "@/lib/captcha";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { failure, invalid, type ActionState } from "@/lib/action-state";
import { redirectWith } from "@/lib/flash";
import { getOrganisationContext, requireSession } from "@/lib/auth/session";
import { contentMatches } from "@/lib/files/types";
import { deleteFiles, storeFile } from "@/lib/files/storage";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { findInvite } from "./repository";
import {
  acceptSchema,
  accessRequestSchema,
  MAX_LOGO_SIZE,
  organisationSchema,
  registerSchema,
} from "./schema";

/** Creates an account only for the email address locked to a valid invitation. */
export async function registerFromInvite(_: ActionState, form: FormData): Promise<ActionState> {
  const input = registerSchema.safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const invite = await findInvite(input.data.token);
  if (invite?.state !== "valid") return failure({ message: "invite_invalid" });
  if (invite.has_account) return { message: "You already have an account. Sign in to continue." };
  const { error } = await createAdminClient().auth.admin.createUser({
    email: invite.email,
    password: input.data.password,
    email_confirm: true,
    user_metadata: { full_name: input.data.fullName },
  });
  if (error) {
    console.error("Account creation failed", error.code);
    return {
      message:
        error.code === "weak_password"
          ? "Choose a stronger password."
          : "We couldn't create the account. Please try again.",
    };
  }
  const supabase = await createClient();
  const signedIn = await supabase.auth.signInWithPassword({
    email: invite.email,
    password: input.data.password,
  });
  if (signedIn.error) redirect(`/sign-in?next=/invite/${input.data.token}`);
  return redirectWith(`/invite/${input.data.token}`, "Account created.");
}

export async function acceptInvite(_: ActionState, form: FormData): Promise<ActionState> {
  const input = acceptSchema.safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  await requireSession();
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("accept_org_invite", {
    p_token: input.data.token,
    p_name: input.data.name,
    p_slug: input.data.slug,
  });
  if (error) return failure(error);
  return redirectWith(`/o/${data}`, "Organisation created.");
}

export async function updateOrganisation(_: ActionState, form: FormData): Promise<ActionState> {
  const input = organisationSchema.safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const v = input.data;
  const { error } = await (
    await createClient()
  ).rpc("update_organisation", {
    p_org: v.orgId,
    p_name: v.name,
    p_timezone: v.timezone,
    p_fiscal_month: v.fiscalMonth,
  });
  if (error) return failure(error);
  revalidatePath(`/o/${v.slug}`, "layout");
  return { ok: true, message: "Organisation details saved." };
}

/** Saves a new logo, or removes it when no file is sent. Only people who manage the organisation. */
export async function saveLogo(slug: string, form: FormData | null): Promise<ActionState> {
  const { organisation, can } = await getOrganisationContext(slug);
  if (!can("org.manage")) return { message: "You can't change this organisation's logo." };
  let path: string | null = null;
  const file = form?.get("logo");
  if (form) {
    if (!(file instanceof File) || file.type !== "image/png" || file.size > MAX_LOGO_SIZE)
      return { message: "Choose a PNG, JPG or WebP image." };
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!contentMatches("image/png", bytes)) return { message: "That image couldn't be read." };
    path = `org-logos/${organisation.id}/${crypto.randomUUID()}.png`;
    if (!(await storeFile(path, bytes, "image/png")))
      return { message: "The logo couldn't be saved. Please try again." };
  }
  const { data: old, error } = await (
    await createClient()
  ).rpc("set_org_logo", { p_org: organisation.id, p_path: path! });
  if (error) {
    if (path) await deleteFiles([path]);
    return failure(error);
  }
  if (old) await deleteFiles([old]);
  revalidatePath(`/o/${slug}`, "layout");
  return { ok: true, message: path ? "Logo saved." : "Logo removed." };
}

export async function requestAccess(_: ActionState, form: FormData): Promise<ActionState> {
  const input = accessRequestSchema.safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  if (!(await passedCaptcha(form))) return CAPTCHA_FAILED;
  const done = {
    ok: true,
    message: "Thanks. We'll review your request and email you if it's approved.",
  };
  if (input.data.website) return done; // Hidden field: only bots fill it in.
  const { error } = await createAdminClient().rpc("submit_access_request", {
    p_org_name: input.data.orgName,
    p_contact_name: input.data.contactName,
    p_email: input.data.email,
    p_message: input.data.message,
  });
  return error ? failure(error) : done;
}
