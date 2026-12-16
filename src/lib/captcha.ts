import "server-only";
import { headers } from "next/headers";

/** The public sign-up and join forms ask for a Cloudflare Turnstile check when both keys are set. Off in development and tests. */
export const captchaOn = () =>
  Boolean(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY && process.env.TURNSTILE_SECRET_KEY);

export const CAPTCHA_FAILED = {
  message: "We couldn't confirm you're a person. Complete the check and try again.",
};

/** True when the form's check passed, or checks are off. Fails closed when Cloudflare can't be reached. */
export async function passedCaptcha(form: FormData) {
  if (!captchaOn()) return true;
  const token = form.get("cf-turnstile-response");
  if (typeof token !== "string" || !token || token.length > 2048) return false;
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim();
  const body = new URLSearchParams({ secret: process.env.TURNSTILE_SECRET_KEY!, response: token });
  if (ip) body.set("remoteip", ip);
  try {
    const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body,
      signal: AbortSignal.timeout(5000),
    });
    const result = (await response.json()) as { success?: boolean };
    return result.success === true;
  } catch {
    return false;
  }
}
