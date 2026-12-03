export function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Close any unclosed markdown code fence so streaming/truncated previews render cleanly. */
export function closeUnclosedFence(md: string): string {
  const matches = md.match(/```/g);
  if (matches && matches.length % 2 === 1) {
    return md + "\n```";
  }
  return md;
}

/** Markdown -> Telegram HTML with safe escaping and placeholder protection. */
export function mdToHtml(md: string): string {
  const safeMd = closeUnclosedFence(md);
  const blocks: string[] = [];
  const inlines: string[] = [];

  let text = safeMd.replace(/```[^\n]*\n?([\s\S]*?)```/g, (_m, code: string) => {
    blocks.push(`<pre>${esc(code.replace(/\n$/, ""))}</pre>`);
    return `\u0000B${blocks.length - 1}\u0000`;
  });

  text = text.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    inlines.push(`<code>${esc(code)}</code>`);
    return `\u0000I${inlines.length - 1}\u0000`;
  });

  text = esc(text);

  // Headings (# Title) -> bold
  text = text.replace(/^#{1,6}\s+(.+)$/gm, "<b>$1</b>");
  // Blockquotes (&gt; quote) -> blockquote
  text = text.replace(/^&gt;\s?(.*)$/gm, "<blockquote>$1</blockquote>");
  // Merge consecutive blockquotes
  text = text.replace(/<\/blockquote>\n<blockquote>/g, "\n");
  // Bullet lists (- item or * item)
  text = text.replace(/^[-*]\s+(.+)$/gm, "• $1");

  // Bold, strikethrough, italic, links
  text = text.replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>");
  text = text.replace(/~~([^~\n]+)~~/g, "<s>$1</s>");
  text = text.replace(/(^|[\s(])\*([^*\n]+)\*/g, "$1<i>$2</i>");
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');

  text = text.replace(/\u0000I(\d+)\u0000/g, (_m, i: string) => inlines[Number(i)] ?? "");
  text = text.replace(/\u0000B(\d+)\u0000/g, (_m, i: string) => blocks[Number(i)] ?? "");
  return text;
}

/**
 * Split raw markdown on line boundaries into chunks where both raw length
 * and rendered HTML length stay safely under Telegram's 4096-char limit.
 */
export function chunkMarkdown(md: string, rawLimit = 3500, htmlLimit = 3950): string[] {
  if (md.length <= rawLimit && mdToHtml(md).length <= htmlLimit) return [md];
  const out: string[] = [];
  let cur = "";
  let inFence = false;
  let fenceLang = "";

  const fits = (candidate: string) =>
    candidate.length <= rawLimit && mdToHtml(candidate).length <= htmlLimit;

  const flush = () => {
    if (!cur) return;
    out.push(inFence ? `${cur}\n\`\`\`` : cur);
    cur = inFence ? `\`\`\`${fenceLang}` : "";
  };

  for (const line of md.split("\n")) {
    const candidate = cur ? `${cur}\n${line}` : line;
    if (!fits(candidate) && cur) {
      flush();
    }

    const nextCandidate = cur ? `${cur}\n${line}` : line;
    if (!fits(nextCandidate)) {
      if (cur && cur !== `\`\`\`${fenceLang}`) flush();
      // Hard-split very long single line
      let rem = line;
      while (rem.length > 0) {
        let take = Math.min(rem.length, rawLimit);
        while (take > 1 && mdToHtml(rem.slice(0, take)).length > htmlLimit) {
          take = Math.floor(take * 0.8);
        }
        const piece = rem.slice(0, take);
        out.push(inFence ? `\`\`\`${fenceLang}\n${piece}\n\`\`\`` : piece);
        rem = rem.slice(take);
      }
      cur = inFence ? `\`\`\`${fenceLang}` : "";
    } else {
      cur = nextCandidate;
    }

    const fenceMatch = line.match(/^```(.*)$/);
    if (fenceMatch) {
      if (!inFence) {
        inFence = true;
        fenceLang = fenceMatch[1].trim();
      } else {
        inFence = false;
        fenceLang = "";
      }
    }
  }

  if (cur && cur !== `\`\`\`${fenceLang}`) {
    out.push(inFence ? `${cur}\n\`\`\`` : cur);
  }
  return out.length ? out : [md];
}

export function truncate(s: string, n: number): string {
  if (s.length <= n) return s;
  return s.slice(0, n) + "…";
}
