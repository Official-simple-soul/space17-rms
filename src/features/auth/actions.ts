"use server";

import { randomBytes } from "node:crypto";
import { redirect } from "next/navigation";
import { z } from "zod";
import { env } from "@/config/env";
import { invalid, type ActionState } from "@/lib/action-state";
import { CAPTCHA_FAILED, captchaToken } from "@/lib/captcha";
import { redirectWith } from "@/lib/flash";
import { getSession, requireSession } from "@/lib/auth/session";
import { safePath } from "@/lib/safe-redirect";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { codeSchema, forgotSchema, resetSchema, signInSchema } from "./schema";

export async function signIn(_: ActionState, form: FormData): Promise<ActionState> {
  const input = signInSchema.safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const captcha = captchaToken(form);
  if (captcha === null) return CAPTCHA_FAILED;
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({
    email: input.data.email,
    password: input.data.password,
    options: { captchaToken: captcha },
  });
  if (error?.code === "captcha_failed") return CAPTCHA_FAILED;
  if (error)
    return {
      message:
        error.status === 429
          ? "Too many attempts. Wait a moment and try again."
          : "Email or password is incorrect.",
    };
  const next = safePath(input.data.next);
  const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (data?.nextLevel === "aal2" && data.currentLevel !== "aal2")
    redirect(`/mfa?next=${encodeURIComponent(next)}`);
  return redirectWith(next, "Signed in.");
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" });
  return redirectWith("/sign-in", "You're signed out.");
}

export async function requestReset(_: ActionState, form: FormData): Promise<ActionState> {
  const input = forgotSchema.safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const captcha = captchaToken(form);
  if (captcha === null) return CAPTCHA_FAILED;
  const supabase = await createClient();
  const { error } = await supabase.auth.resetPasswordForEmail(input.data.email, {
    redirectTo: `${env.appUrl}/auth/callback?next=/reset-password`,
    captchaToken: captcha,
  });
  if (error?.code === "captcha_failed") return CAPTCHA_FAILED;
  if (error) console.error("Password reset request failed", error.code);
  // Same answer either way, so accounts cannot be discovered.
  return {
    ok: true,
    message: "If that email has an account, a reset link is on its way. Open it in this browser.",
  };
}

export async function resetPassword(_: ActionState, form: FormData): Promise<ActionState> {
  const input = resetSchema.safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  await requireSession();
  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ password: input.data.password });
  if (error)
    return {
      message:
        error.code === "same_password"
          ? "Choose a password you haven't used here."
          : "We couldn't update the password. Request a new link.",
    };
  await supabase.auth.signOut({ scope: "others" });
  return redirectWith("/", "Password changed.");
}

export async function startEnrolment(): Promise<
  { factorId: string; qr: string; secret: string } | { error: string }
> {
  await requireSession();
  const supabase = await createClient();
  const { data: factors } = await supabase.auth.mfa.listFactors();
  if (factors?.totp.length) return { error: "Two-step verification is already on." };
  for (const factor of factors?.all.filter((f) => f.status === "unverified") ?? [])
    await supabase.auth.mfa.unenroll({ factorId: factor.id });
  const { data, error } = await supabase.auth.mfa.enroll({
    factorType: "totp",
    friendlyName: "Authenticator app",
    issuer: "space17 RMS",
  });
  if (error) return { error: "We couldn't start setup. Please try again." };
  // The image ends with a line break, which next/image rejects in development.
  return { factorId: data.id, qr: data.totp.qr_code.trim(), secret: data.totp.secret };
}

export async function verifyCode(_: ActionState, form: FormData): Promise<ActionState> {
  const input = codeSchema.safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  const supabase = await createClient();
  const { error } = await supabase.auth.mfa.challengeAndVerify({
    factorId: input.data.factorId,
    code: input.data.code,
  });
  if (error) return { message: "That code didn't work. Check your app and try again." };
  return redirectWith(safePath(input.data.next), "Code verified.");
}

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** Ten new one-time codes, shown once. Replaces any earlier ones. */
export async function createRecoveryCodes(): Promise<{ codes: string[] } | { error: string }> {
  const session = await requireSession();
  if (session.aal !== "aal2") return { error: "Verify with your authenticator app first." };
  const codes = Array.from({ length: 10 }, () => {
    const bytes = randomBytes(10);
    const chars = [...bytes].map((b) => ALPHABET[b % 32]).join("");
    return `${chars.slice(0, 5)}-${chars.slice(5)}`;
  });
  const { error } = await (await createClient()).rpc("create_recovery_codes", { p_codes: codes });
  if (error) return { error: "We couldn't create codes. Please try again." };
  return { codes };
}

const recoverySchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z]{5}-?[0-9A-Za-z]{5}$/, "Enter a recovery code, like ABCDE-23456."),
  next: z.string().optional(),
});

/** Signs in with a recovery code instead of the authenticator, then asks for a new authenticator. */
export async function redeemRecoveryCode(_: ActionState, form: FormData): Promise<ActionState> {
  const input = recoverySchema.safeParse(Object.fromEntries(form));
  if (!input.success) return invalid(input.error);
  // Not requireSession: that sends people without their second step back to this page.
  const session = await getSession();
  if (!session) redirect("/sign-in");
  const supabase = await createClient();
  const { data: ok, error } = await supabase.rpc("use_recovery_code", { p_code: input.data.code });
  if (error)
    return {
      message:
        error.message === "too_many_attempts"
          ? "Too many tries. Wait 15 minutes and try again."
          : "Something went wrong. Please try again.",
    };
  if (!ok) return { fieldErrors: { code: ["That code didn't work, or it was already used."] } };
  const admin = createAdminClient();
  const { data: factors } = await admin.auth.admin.mfa.listFactors({ userId: session.userId });
  for (const factor of factors?.factors ?? [])
    await admin.auth.admin.mfa.deleteFactor({ id: factor.id, userId: session.userId });
  await supabase.auth.refreshSession();
  // The phone may have been stolen rather than lost: end every other session.
  await supabase.auth.signOut({ scope: "others" });
  const next = safePath(input.data.next);
  return redirectWith(
    `/mfa?next=${encodeURIComponent(next)}`,
    "Recovery code accepted. Set up your authenticator app again.",
  );
}
