import { describe, expect, test } from "bun:test";
import { prepareSpeechText } from "../src/tts";

describe("tts", () => {
  test("prepareSpeechText strips markdown and replaces code blocks", () => {
    const res = prepareSpeechText("## أهلاً\n```ts\nconsole.log(1)\n```\nتمام **يا ريس**");
    expect(res).toContain("أهلاً");
    expect(res).toContain("يوجد كود برمجي في الرسالة");
    expect(res).toContain("تمام يا ريس");
    expect(res).not.toContain("```");
    expect(res).not.toContain("**");
  });
});
