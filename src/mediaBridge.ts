import { InputFile, type Bot } from "grammy";
import { statSync, unlinkSync } from "node:fs";
import { extname, resolve } from "node:path";
import { CFG, HOME } from "./config";
import { esc, truncate } from "./format";
import { takeScreenshot } from "./screenshot";

export type MediaKind = "photo" | "video" | "doc" | "audio" | "voice" | "screenshot" | "auto";

export type MediaDirective = {
  kind: Exclude<MediaKind, "auto">;
  path?: string;
};

const TAG_RE = /\[TG_(PHOTO|VIDEO|DOC|DOCUMENT|AUDIO|VOICE|SCREENSHOT)(?::\s*([^\]]+?))?\]/gi;

const PHOTO_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const VIDEO_EXTS = new Set([".mp4", ".mov", ".mkv", ".webm", ".avi"]);
const AUDIO_EXTS = new Set([".mp3", ".wav", ".m4a", ".flac", ".aac"]);
const VOICE_EXTS = new Set([".ogg", ".oga", ".opus"]);

export function inferMediaKind(filePath: string): Exclude<MediaKind, "screenshot" | "auto"> {
  const ext = extname(filePath).toLowerCase();
  if (PHOTO_EXTS.has(ext)) return "photo";
  if (VIDEO_EXTS.has(ext)) return "video";
  if (VOICE_EXTS.has(ext)) return "voice";
  if (AUDIO_EXTS.has(ext)) return "audio";
  return "doc";
}

export function parseMediaDirectives(text: string): {
  cleanText: string;
  directives: MediaDirective[];
} {
  const directives: MediaDirective[] = [];
  const cleanText = text
    .replace(TAG_RE, (_full, rawKind: string, rawPath?: string) => {
      const k = rawKind.toUpperCase();
      if (k === "SCREENSHOT") {
        directives.push({ kind: "screenshot" });
        return "";
      }
      const cleanedPath = (rawPath ?? "").trim().replace(/^["']|["']$/g, "");
      if (!cleanedPath) return "";
      const kind: Exclude<MediaKind, "auto" | "screenshot"> =
        k === "PHOTO"
          ? "photo"
          : k === "VIDEO"
            ? "video"
            : k === "AUDIO"
              ? "audio"
              : k === "VOICE"
                ? "voice"
                : "doc";
      directives.push({ kind, path: cleanedPath });
      return "";
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { cleanText, directives };
}

export async function sendMediaFile(
  bot: Bot,
  chatId: number,
  rawPath: string,
  kind: MediaKind = "auto",
  workdir = CFG.workdir
): Promise<void> {
  const expanded = rawPath.replace(/^~(?=\/|$|\\)/, HOME);
  const full = resolve(workdir, expanded);

  let st;
  try {
    st = statSync(full);
  } catch {
    await bot.api.sendMessage(chatId, `⚠️ الملف غير موجود: <code>${esc(full)}</code>`, { parse_mode: "HTML" });
    return;
  }
  if (st.isDirectory()) {
    await bot.api.sendMessage(chatId, `⚠️ هذا مجلد وليس ملفاً: <code>${esc(full)}</code>`, { parse_mode: "HTML" });
    return;
  }
  if (st.size > 48 * 1024 * 1024) {
    await bot.api.sendMessage(chatId, "⚠️ الملف أكبر من حد تليجرام المسموح (50MB).");
    return;
  }

  const resolvedKind = kind === "auto" ? inferMediaKind(full) : kind;
  const input = new InputFile(full);
  try {
    if (resolvedKind === "photo") await bot.api.sendPhoto(chatId, input);
    else if (resolvedKind === "video") await bot.api.sendVideo(chatId, input);
    else if (resolvedKind === "voice") await bot.api.sendVoice(chatId, input);
    else if (resolvedKind === "audio") await bot.api.sendAudio(chatId, input);
    else await bot.api.sendDocument(chatId, input);
  } catch (e: any) {
    // Fallback to document if Telegram rejects photo/video dimensions or format
    if (resolvedKind !== "doc") {
      try {
        await bot.api.sendDocument(chatId, new InputFile(full));
        return;
      } catch {}
    }
    await bot.api.sendMessage(
      chatId,
      `⚠️ تعذّر إرسال الملف (<code>${esc(full)}</code>):\n<code>${esc(truncate(e?.message ?? String(e), 220))}</code>`,
      { parse_mode: "HTML" }
    );
  }
}

export async function dispatchMediaDirectives(
  bot: Bot,
  chatId: number,
  finalText: string,
  workdir = CFG.workdir
): Promise<void> {
  const { directives } = parseMediaDirectives(finalText);
  if (!directives.length) return;

  for (const d of directives) {
    if (d.kind === "screenshot") {
      let shotPath: string | null = null;
      try {
        shotPath = await takeScreenshot();
        await bot.api.sendPhoto(chatId, new InputFile(shotPath));
      } catch (e: any) {
        console.error("Screenshot failed:", e);
        await bot.api
          .sendMessage(chatId, `⚠️ تعذّر أخذ لقطة الشاشة:\n<code>${esc(truncate(e?.message ?? String(e), 250))}</code>`, {
            parse_mode: "HTML",
          })
          .catch(() => {});
      } finally {
        if (shotPath) {
          try {
            unlinkSync(shotPath);
          } catch {}
        }
      }
      continue;
    }

    if (d.path) {
      await sendMediaFile(bot, chatId, d.path, d.kind, workdir);
    }
  }
}
