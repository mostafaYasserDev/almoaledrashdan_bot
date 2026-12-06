import type { Bot, Context } from "grammy";
import { readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CFG, TMP_DIR } from "../config";
import { esc, truncate } from "../format";
import { runPrompt } from "../runtime";
import * as state from "../state";
import { resolveFfmpeg } from "../tts";
import { tryHandleOwnerReply } from "./contact";
import { tryHandleChannelPostInput } from "./groupMenu";

type AlbumEntry = {
  chatId: number;
  files: string[];
  captions: string[];
  timer: ReturnType<typeof setTimeout>;
};

const albums = new Map<string, AlbumEntry>();

async function downloadFile(bot: Bot, fileId: string, ext: string): Promise<{ uri: string; path: string }> {
  const f = await bot.api.getFile(fileId);
  if (!f.file_path) throw new Error("ملف تليجرام غير متاح");
  const res = await fetch(`https://api.telegram.org/file/bot${CFG.token}/${f.file_path}`, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`تنزيل الملف فشل (${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  const path = join(TMP_DIR, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);
  writeFileSync(path, buf);
  return { uri: `file://${path}`, path };
}

async function refineTranscript(raw: string): Promise<string> {
  if (!CFG.groqKey || raw.length < 4) return raw;
  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${CFG.groqKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "llama-3.3-70b-versatile",
        temperature: 0,
        max_tokens: 400,
        messages: [
          {
            role: "system",
            content:
              "صحّح فقط الأخطاء الإملائية الواضحة في النص الصوتي المفرّغ التالي مع الحفاظ التام على لهجة المتحدث الأصلية (مصري، خليجي، شامي، مغاربي، أو فصحى) دون تغيير المفردات أو المعنى. أعد النص المصحح فقط دون أي شرح.",
          },
          { role: "user", content: raw },
        ],
      }),
      signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) return raw;
    const j: any = await res.json();
    const cleaned = String(j?.choices?.[0]?.message?.content ?? "").trim();
    return cleaned || raw;
  } catch {
    return raw;
  }
}

async function preprocessAudioForWhisper(inputPath: string): Promise<{ path: string; filename: string; mimeType: string; cleanup: boolean }> {
  const ffmpeg = resolveFfmpeg();
  if (!ffmpeg) {
    const ext = inputPath.includes(".") ? inputPath.slice(inputPath.lastIndexOf(".")) : ".ogg";
    return { path: inputPath, filename: `audio${ext}`, mimeType: "audio/ogg", cleanup: false };
  }
  const wavPath = `${inputPath}.16k.wav`;
  try {
    const proc = Bun.spawn(
      [
        ffmpeg,
        "-y",
        "-i",
        inputPath,
        "-vn",
        "-ar",
        "16000",
        "-ac",
        "1",
        "-c:a",
        "pcm_s16le",
        wavPath,
      ],
      { stdout: "ignore", stderr: "ignore" }
    );
    const code = await proc.exited;
    if (code === 0 && statSync(wavPath).size > 0) {
      return { path: wavPath, filename: "audio.wav", mimeType: "audio/wav", cleanup: true };
    }
  } catch {}
  const ext = inputPath.includes(".") ? inputPath.slice(inputPath.lastIndexOf(".")) : ".ogg";
  return { path: inputPath, filename: `audio${ext}`, mimeType: "audio/ogg", cleanup: false };
}

async function tryLocalWhisper(wavPath: string): Promise<string | null> {
  if (!CFG.localWhisperBin || !CFG.localWhisperModel) return null;
  try {
    const proc = Bun.spawn(
      [CFG.localWhisperBin, "-m", CFG.localWhisperModel, "-f", wavPath, "-l", "ar", "--no-timestamps"],
      { stdout: "pipe", stderr: "ignore" }
    );
    const [code, out] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    if (code === 0 && out.trim()) return out.trim();
  } catch {}
  return null;
}

export async function transcribe(path: string, filename: string, mimeType: string): Promise<string> {
  const prepared = await preprocessAudioForWhisper(path);
  try {
    const localText = await tryLocalWhisper(prepared.path);
    if (localText) return localText;

    if (!CFG.groqKey) throw new Error("مفتاح Groq مش موجود لتفريغ الصوت");
    const bytes = readFileSync(prepared.path);
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: prepared.cleanup ? prepared.mimeType : mimeType }), prepared.cleanup ? prepared.filename : filename);
    form.append("model", "whisper-large-v3");
    form.append("language", "ar");
    form.append("temperature", "0");
    form.append("response_format", "json");
    const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${CFG.groqKey}` },
      body: form,
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`Groq ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const j: any = await res.json();
    const raw = String(j.text ?? "").trim();
    if (!raw) return "";
    return refineTranscript(raw);
  } finally {
    if (prepared.cleanup) safeUnlink(prepared.path);
  }
}

function safeUnlink(path: string) {
  try {
    unlinkSync(path);
  } catch {}
}

export async function transcribeTelegramVoice(bot: Bot, fileId: string, ext = ".ogg", mimeType = "audio/ogg"): Promise<string | null> {
  if (!CFG.groqKey) return null;
  let filePath: string | null = null;
  try {
    const dl = await downloadFile(bot, fileId, ext);
    filePath = dl.path;
    const text = await transcribe(dl.path, `audio${ext}`, mimeType);
    return text || null;
  } catch {
    return null;
  } finally {
    if (filePath) safeUnlink(filePath);
  }
}

export function cleanupOldTmpFiles(maxAgeMs = 30 * 60_000) {
  try {
    const cutoff = Date.now() - maxAgeMs;
    for (const name of readdirSync(TMP_DIR)) {
      const p = join(TMP_DIR, name);
      try {
        if (statSync(p).mtimeMs < cutoff) unlinkSync(p);
      } catch {}
    }
  } catch {}
}

async function handleVoiceOrAudio(
  bot: Bot,
  ctx: Context,
  fileId: string,
  ext: string,
  mimeType: string
) {
  let filePath: string | null = null;
  try {
    await ctx.replyWithChatAction("typing");
    const dl = await downloadFile(bot, fileId, ext);
    filePath = dl.path;
    const text = await transcribe(dl.path, `audio${ext}`, mimeType);
    if (!text) return void (await ctx.reply("⚠️ مقدرتش أفهم الصوت."));
    const chatId = ctx.chat!.id;
    const mode = state.getTranscriptMode(chatId);
    if (mode === "full") {
      await ctx.reply(`🎤 <i>${esc(text)}</i>`, { parse_mode: "HTML" });
      await runPrompt(bot, chatId, text, [], { isVoiceInput: true });
    } else if (mode === "silent") {
      if (ctx.message?.message_id) {
        await bot.api.setMessageReaction(chatId, ctx.message.message_id, [{ type: "emoji", emoji: "👍" }]).catch(() => {});
      }
      await runPrompt(bot, chatId, text, [], { isVoiceInput: true });
    } else {
      if (ctx.message?.message_id) {
        await bot.api.setMessageReaction(chatId, ctx.message.message_id, [{ type: "emoji", emoji: "👍" }]).catch(() => {});
      }
      await runPrompt(bot, chatId, text, [], { transcript: text, isVoiceInput: true });
    }
  } catch (e: any) {
    await ctx.reply(`⚠️ الصوت: ${truncate(e?.message ?? String(e), 200)}`);
  } finally {
    if (filePath) safeUnlink(filePath);
  }
}

function enqueueMediaItem(bot: Bot, chatId: number, mediaGroupId: string | undefined, uri: string, caption: string) {
  if (!mediaGroupId) {
    void runPrompt(bot, chatId, caption, [uri]);
    return;
  }
  const key = `${chatId}:${mediaGroupId}`;
  const existing = albums.get(key);
  if (existing) {
    clearTimeout(existing.timer);
    existing.files.push(uri);
    if (caption) existing.captions.push(caption);
    existing.timer = setTimeout(() => {
      albums.delete(key);
      const text = existing.captions.join("\n") || `راجع الملفات المرفقة (${existing.files.length})`;
      void runPrompt(bot, chatId, text, existing.files);
    }, 900);
  } else {
    const entry: AlbumEntry = {
      chatId,
      files: [uri],
      captions: caption ? [caption] : [],
      timer: setTimeout(() => {
        albums.delete(key);
        const text = entry.captions.join("\n") || `راجع الملفات المرفقة (${entry.files.length})`;
        void runPrompt(bot, chatId, text, entry.files);
      }, 900),
    };
    albums.set(key, entry);
  }
}

export function registerMedia(bot: Bot) {
  bot.on("message:text", async (ctx) => {
    const text = ctx.message.text;
    if (text.startsWith("/")) return;
    if (await tryHandleChannelPostInput(bot, ctx)) return;
    if (await tryHandleOwnerReply(bot, ctx)) return;
    await runPrompt(bot, ctx.chat.id, text);
  });

  bot.on("message:voice", async (ctx) => {
    if (await tryHandleOwnerReply(bot, ctx)) return;
    const v = ctx.message.voice;
    await handleVoiceOrAudio(bot, ctx, v.file_id, ".ogg", v.mime_type || "audio/ogg");
  });

  bot.on("message:audio", async (ctx) => {
    if (await tryHandleOwnerReply(bot, ctx)) return;
    const a = ctx.message.audio;
    const name = a.file_name ?? "";
    const ext = name.includes(".") ? name.slice(name.lastIndexOf(".")) : ".mp3";
    await handleVoiceOrAudio(bot, ctx, a.file_id, ext, a.mime_type || "audio/mpeg");
  });

  bot.on("message:document", async (ctx) => {
    if (await tryHandleChannelPostInput(bot, ctx)) return;
    if (await tryHandleOwnerReply(bot, ctx)) return;
    try {
      const doc = ctx.message.document;
      if (doc.file_size && doc.file_size > 20 * 1024 * 1024) {
        return void (await ctx.reply("⚠️ الملف أكبر من 20MB."));
      }
      const name = doc.file_name ?? "file";
      const ext = name.includes(".") ? name.slice(name.lastIndexOf(".")) : "";
      const { uri } = await downloadFile(bot, doc.file_id, ext);
      enqueueMediaItem(bot, ctx.chat.id, ctx.message.media_group_id, uri, ctx.message.caption ?? `راجع الملف: ${name}`);
    } catch (e: any) {
      await ctx.reply(`⚠️ الملف: ${truncate(e?.message ?? String(e), 200)}`);
    }
  });

  bot.on("message:photo", async (ctx) => {
    if (await tryHandleChannelPostInput(bot, ctx)) return;
    if (await tryHandleOwnerReply(bot, ctx)) return;
    try {
      const sizes = ctx.message.photo;
      const best = sizes[sizes.length - 1];
      const { uri } = await downloadFile(bot, best.file_id, ".jpg");
      enqueueMediaItem(bot, ctx.chat.id, ctx.message.media_group_id, uri, ctx.message.caption ?? "راجع الصورة دي");
    } catch (e: any) {
      await ctx.reply(`⚠️ الصورة: ${truncate(e?.message ?? String(e), 200)}`);
    }
  });
}
