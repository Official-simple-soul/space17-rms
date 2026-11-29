import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const parse = vi.fn();
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    beta = { messages: { parse } };
  },
}));
const { aiConfigured, draftReceiptDescription } = await import("@/lib/ai/receipt-draft");

const input = {
  description: "rice",
  seller: "Mama Nkechi",
  location: null,
  date: "2026-11-20",
  total: "₦15,000.00",
  category: "Food",
  reason: "Market stall",
  items: [{ description: "Rice", quantity: 2, price: "₦7,500.00" }],
  files: [
    { mime: "image/jpeg", kind: "purchase_photo", data: new Uint8Array([1, 2]) },
    { mime: "application/pdf", kind: "transfer_proof", data: new Uint8Array([3]) },
  ],
};
const reply = (description: string | null, stop = "end_turn") => ({
  model: "claude-opus-5-5",
  stop_reason: stop,
  usage: { input_tokens: 900, output_tokens: 40 },
  parsed_output: description === null ? null : { description },
});

describe("AI receipt wording", () => {
  beforeEach(() => parse.mockReset());

  it("is unavailable without a key", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    expect(aiConfigured()).toBe(false);
    vi.stubEnv("ANTHROPIC_API_KEY", "set");
    expect(aiConfigured()).toBe(true);
  });

  it("sends the record and the photos, and returns one tidy line", async () => {
    parse.mockResolvedValue(reply("  Two bags of rice\\n for the kitchen  ".replace("\\n", "\n")));
    const result = await draftReceiptDescription(input);
    expect(result).toEqual({
      ok: true,
      description: "Two bags of rice for the kitchen",
      model: "claude-opus-5-5",
      input: 900,
      output: 40,
    });
    const request = parse.mock.calls[0][0];
    expect(request.model).toBe("claude-opus-5-5");
    expect(request.fallbacks).toBe("default");
    expect(request.system).toContain("Never invent items");
    const content = request.messages[0].content;
    expect(content.map((c: { type: string }) => c.type)).toEqual(["image", "document", "text"]);
    expect(content[2].text).toContain('"seller":"Mama Nkechi"');
    expect(content[2].text).toContain("purchase photo, transfer proof");
  });

  it("gives up cleanly on a refusal or an empty answer, keeping the usage", async () => {
    parse.mockResolvedValue(reply("Rice", "refusal"));
    expect(await draftReceiptDescription(input)).toMatchObject({ ok: false, input: 900 });
    parse.mockResolvedValue(reply(null));
    expect(await draftReceiptDescription(input)).toMatchObject({ ok: false });
  });

  it("never returns more than the receipt can hold", async () => {
    parse.mockResolvedValue(reply("a".repeat(300)));
    const result = await draftReceiptDescription(input);
    expect(result.ok && result.description.length).toBe(200);
  });
});
