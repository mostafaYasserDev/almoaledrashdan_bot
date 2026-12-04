import { InlineKeyboard, type Api } from "grammy";
import { chunkMarkdown, esc, mdToHtml, truncate } from "./format";

const THINKING_LINES = [
  "🤔 شمّرنا الأكمام… لحظة وبجهّز الرد",
  "🤔 على بركة الله… بقلّب في الأوراق",
  "🤔 حاضر يا ريس… بشوف الحكاية إيه",
  "🤔 بسم الله… بنظّم الأفكار",
];

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function toolLabel(name: string, input: any): string {
  const n = (name || "").toLowerCase();
  const inp = input ?? {};
  const detail =
    inp.filePath || inp.path || inp.pattern || inp.query || inp.command || inp.url || inp.description || "";
  const d = typeof detail === "string" ? truncate(detail.replace(/\s+/g, " "), 55) : "";
  const withDetail = (label: string) => (d ? `${label}: <code>${esc(d)}</code>` : label);
  if (n.includes("read")) return withDetail("📖 بقرأ ملف");
  if (n.includes("write") || n.includes("edit") || n.includes("patch")) return withDetail("✏️ بعدّل ملف");
  if (n.includes("bash") || n.includes("shell") || n.includes("terminal")) return withDetail("💻 بنفّذ أمر");
  if (n.includes("grep") || n.includes("glob") || n.includes("search")) return withDetail("🔍 بدوّر في الملفات");
  if (n.includes("webfetch") || n.includes("fetch")) return withDetail("🌐 بطلّ على رابط");
  if (n.includes("websearch")) return withDetail("🔎 بسأل في النت");
  if (n.includes("task") || n.includes("subagent")) return withDetail("🤖 المساعد شغّال");
  if (n.includes("todo")) return "📋 برتّب الخطوات";
  return withDetail("🛠️ شغّال على أداة");
}

export class Turn {
  api: Api;
  chatId: number;
  sessionId: string;
  placeholderId: number | null = null;
  parts: string[] = [];
  status = "";
  prefixHtml = "";
  startedAt = Date.now();
  done = false;
  retrying = false;
  onFinish?: (finalText?: string) => void;
  private lastRendered = "";
  private lastRenderAt = 0;
  private rateLimitedUntil = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private pending = false;

  constructor(api: Api, chatId: number, sessionId: string) {
    this.api = api;
    this.chatId = chatId;
    this.sessionId = sessionId;
  }

  private abortMarkup() {
    return new InlineKeyboard().text("⛔ إيقاف", `abort:${this.sessionId}`);
  }

  async start() {
    try {
      const initial = this.prefixHtml ? `${this.prefixHtml}\n\n${pick(THINKING_LINES)}` : pick(THINKING_LINES);
      const m = await this.api.sendMessage(this.chatId, initial, {
        parse_mode: "HTML",
        reply_markup: this.abortMarkup(),
      });
      this.placeholderId = m.message_id;
      console.log("turn start", this.chatId, "msg", m.message_id);
    } catch {}
    this.heartbeat = setInterval(() => {
      if (this.done) return;
      void this.api.sendChatAction(this.chatId, "typing").catch(() => {});
      const secs = Math.floor((Date.now() - this.startedAt) / 1000);
      if (secs >= 25 && !this.status && !this.parts.join("").trim()) {
        this.status = `⏳ لسه شغّالين عليها… (${secs} ث)`;
      }
      this.schedule(true);
    }, 15000);
  }

  resetForRetry(statusMsg: string) {
    this.parts = [];
    this.startedAt = Date.now();
    this.lastRendered = "";
    this.status = statusMsg;
    this.schedule(true);
  }

  ensurePart() {
    if (!this.parts.length) this.parts.push("");
  }

  append(delta: string) {
    this.ensurePart();
    this.parts[this.parts.length - 1] += delta;
    this.schedule();
  }

  newPart() {
    this.parts.push("");
  }

  setFullText(text: string) {
    if (!this.parts.length) this.parts.push("");
    this.parts[this.parts.length - 1] = text;
    this.schedule();
  }

  setStatus(s: string) {
    this.status = s;
    this.schedule();
  }

  tool(name: string, input: any) {
    this.status = toolLabel(name, input);
    this.schedule(true);
  }

  toolDone() {
    this.status = "";
    this.schedule();
  }

  /** Keep streamed text anchored at the top and place quiet status footer at the bottom so text never jumps. */
  private composeHtml(): { html: string; plain: string } {
    const text = this.parts.join("\n\n").trim();
    const secs = Math.floor((Date.now() - this.startedAt) / 1000);
    const shownText = text.length > 3200 ? truncate(text, 3200) + "\n\n…" : text;

    const footerParts: string[] = [];
    if (this.status) footerParts.push(this.status);
    if (secs >= 25) footerParts.push(`<i>⏳ ${secs} ث</i>`);

    if (!shownText && !footerParts.length) {
      const fallback = pick(THINKING_LINES);
      return {
        html: this.prefixHtml ? `${this.prefixHtml}\n\n${fallback}` : fallback,
        plain: fallback,
      };
    }

    const bodyHtml = shownText ? mdToHtml(shownText) : "";
    const footerHtml = footerParts.length ? `<i>${footerParts.join(" • ")}</i>` : "";
    const html = [this.prefixHtml, bodyHtml, footerHtml].filter(Boolean).join("\n\n");
    const plain = [shownText, footerParts.join(" • ")].filter(Boolean).join("\n\n");
    return { html, plain };
  }

  schedule(force = false) {
    if (this.done) return;
    const now = Date.now();
    const minWait = Math.max(0, this.rateLimitedUntil - now);
    const wait = Math.max(minWait, force ? 0 : Math.max(0, 2200 - (now - this.lastRenderAt)));
    if (this.pending) return;
    this.pending = true;
    this.timer = setTimeout(() => {
      this.pending = false;
      void this.render();
    }, wait);
  }

  private async render() {
    if (this.done || !this.placeholderId) return;
    const { html, plain } = this.composeHtml();
    if (html === this.lastRendered) return;
    this.lastRendered = html;
    this.lastRenderAt = Date.now();
    try {
      await this.api.editMessageText(this.chatId, this.placeholderId, html, {
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        reply_markup: this.abortMarkup(),
      });
    } catch (e: any) {
      const retryAfter = e?.parameters?.retry_after;
      if (typeof retryAfter === "number" && retryAfter > 0) {
        this.rateLimitedUntil = Date.now() + retryAfter * 1000;
        this.lastRendered = "";
        this.schedule();
        return;
      }
      const d = String(e?.description ?? e?.message ?? "");
      if (/message is not modified/i.test(d)) return;
      if (/can't be edited|message to edit not found/i.test(d)) return;
      console.error("turn edit failed:", d);
      try {
        await this.api.editMessageText(this.chatId, this.placeholderId, plain.slice(0, 4000), {
          reply_markup: this.abortMarkup(),
        });
        this.lastRendered = "";
      } catch {}
    }
  }

  private cleanup() {
    this.done = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.heartbeat) clearInterval(this.heartbeat);
  }

  async finish(finalText?: string) {
    if (this.done) return;
    if (finalText) this.setFullText(finalText);
    this.cleanup();
    const text = this.parts.join("\n\n").trim();
    console.log("turn finish", this.chatId, "chars", text.length);
    if (!this.placeholderId) {
      if (text) await this.sendLong(text);
      this.onFinish?.(text);
      return;
    }
    if (!text) {
      try {
        await this.api.editMessageText(this.chatId, this.placeholderId, "✅ خلصت المهمة، بس مفيش نص أرجعه.", {
          parse_mode: "HTML",
        });
      } catch {}
      this.onFinish?.("");
      return;
    }
    const prefixLen = this.prefixHtml ? this.prefixHtml.length + 2 : 0;
    const chunks = chunkMarkdown(text, Math.max(1500, 3500 - prefixLen), Math.max(2000, 3950 - prefixLen));
    const firstHtml = this.prefixHtml ? `${this.prefixHtml}\n\n${mdToHtml(chunks[0])}` : mdToHtml(chunks[0]);
    try {
      await this.api.editMessageText(this.chatId, this.placeholderId, firstHtml, {
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
      });
    } catch {
      try {
        await this.api.editMessageText(this.chatId, this.placeholderId, chunks[0].slice(0, 4000));
      } catch {}
    }
    for (let i = 1; i < chunks.length; i++) {
      try {
        await this.api.sendMessage(this.chatId, mdToHtml(chunks[i]), {
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
        });
      } catch {
        await this.api.sendMessage(this.chatId, chunks[i].slice(0, 4000)).catch(() => {});
      }
    }
    this.onFinish?.(text);
  }

  async sendLong(text: string) {
    for (const c of chunkMarkdown(text, 3500, 3950)) {
      await this.api.sendMessage(this.chatId, mdToHtml(c), { parse_mode: "HTML" }).catch(() => {});
    }
  }

  async fail(message: string) {
    if (this.done) return;
    this.cleanup();
    const body = `⚠️ ${esc(message)}`;
    if (this.placeholderId) {
      await this.api
        .editMessageText(this.chatId, this.placeholderId, body, { parse_mode: "HTML" })
        .catch(() => {});
    } else {
      await this.api.sendMessage(this.chatId, body, { parse_mode: "HTML" }).catch(() => {});
    }
    this.onFinish?.();
  }
}
