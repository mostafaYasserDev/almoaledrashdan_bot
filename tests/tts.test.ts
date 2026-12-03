import { describe, expect, test } from "bun:test";
import { prepareSpeechText, splitSpeechChunks } from "../src/tts";

describe("tts", () => {
  test("prepareSpeechText strips markdown and replaces code blocks", () => {
    const res = prepareSpeechText("## أهلاً\n```ts\nconsole.log(1)\n```\nتمام **يا ريس**");
    expect(res).toContain("أهلاً");
    expect(res).toContain("يوجد كود برمجي في الرسالة");
    expect(res).toContain("تمام يا ريس");
    expect(res).not.toContain("```");
    expect(res).not.toContain("**");
  });

  test("splitSpeechChunks respects max length and sentence boundaries", () => {
    const text = "أهلاً بك يا صديقي. كيف حالك اليوم؟ أتمنى أن يكون يومك سعيداً ومليئاً بالإنجازات الرائعة في البرمجة والعمل المستمر.";
    const chunks = splitSpeechChunks(text, 55);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(55);
    }
    expect(chunks.join(" ")).toContain("أهلاً بك");
    expect(chunks.join(" ")).toContain("والعمل المستمر.");
  });
});
