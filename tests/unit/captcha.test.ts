import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.9, 10.0.0.1" }),
}));
const { captchaOn, captchaToken, passedCaptcha } = await import("@/lib/captcha");

const form = (token?: string) => {
  const f = new FormData();
  if (token !== undefined) f.set("cf-turnstile-response", token);
  return f;
};
const on = () => {
  vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "site");
  vi.stubEnv("TURNSTILE_SECRET_KEY", "secret");
};

describe("the public-form check", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("is off without keys, so local use and tests are unaffected", async () => {
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "");
    expect(captchaOn()).toBe(false);
    expect(await passedCaptcha(form())).toBe(true);
    expect(captchaToken(form())).toBeUndefined();
  });

  it("asks Cloudflare, with the visitor's address, and believes only a clear yes", async () => {
    on();
    const fetch = vi.fn().mockResolvedValue({ json: async () => ({ success: true }) });
    vi.stubGlobal("fetch", fetch);
    expect(await passedCaptcha(form("tok"))).toBe(true);
    const body = fetch.mock.calls[0][1].body as URLSearchParams;
    expect(Object.fromEntries(body)).toEqual({
      secret: "secret",
      response: "tok",
      remoteip: "203.0.113.9",
    });
    fetch.mockResolvedValue({ json: async () => ({ success: false }) });
    expect(await passedCaptcha(form("tok"))).toBe(false);
  });

  it("fails closed", async () => {
    on();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect(await passedCaptcha(form("tok"))).toBe(false);
    expect(await passedCaptcha(form())).toBe(false);
    expect(captchaToken(form())).toBeNull();
    expect(captchaToken(form("tok"))).toBe("tok");
  });
});
