import { describe, expect, test } from "bun:test";
import { chunkMarkdown, closeUnclosedFence, esc, mdToHtml, truncate } from "../src/format";

describe("format", () => {
  test("esc escapes HTML entities", () => {
    expect(esc("a < b & c > d")).toBe("a &lt; b &amp; c &gt; d");
  });

  test("mdToHtml converts headings, bold, italic, strike, lists, quotes, code", () => {
    const md = [
      "# عنوان",
      "> اقتباس <آمن>",
      "- عنصر **مهم** و *مائل* و ~~مشطوب~~",
      "كود `**not bold** <tag>` هنا",
      "```ts\nconst x = 1 < 2;\n```",
    ].join("\n");

    const html = mdToHtml(md);
    expect(html).toContain("<b>عنوان</b>");
    expect(html).toContain("<blockquote>اقتباس &lt;آمن&gt;</blockquote>");
    expect(html).toContain("• عنصر <b>مهم</b> و <i>مائل</i> و <s>مشطوب</s>");
    expect(html).toContain("<code>**not bold** &lt;tag&gt;</code>");
    expect(html).toContain("<pre>const x = 1 &lt; 2;</pre>");
  });

  test("closeUnclosedFence closes unclosed code blocks", () => {
    expect(closeUnclosedFence("```js\nconsole.log(1)")).toBe("```js\nconsole.log(1)\n```");
    expect(closeUnclosedFence("```js\nconsole.log(1)\n```")).toBe("```js\nconsole.log(1)\n```");
  });

  test("chunkMarkdown keeps HTML under limit and preserves code fences", () => {
    const longCode = "```ts\n" + Array.from({ length: 150 }, (_, i) => `const v${i} = "<tag>";`).join("\n") + "\n```";
    const chunks = chunkMarkdown(longCode, 800, 1200);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(mdToHtml(c).length).toBeLessThanOrEqual(1200);
      expect((c.match(/```/g) ?? []).length % 2).toBe(0);
    }
  });

  test("truncate adds ellipsis when over limit", () => {
    expect(truncate("hello", 10)).toBe("hello");
    expect(truncate("hello world", 5)).toBe("hello…");
  });
});
