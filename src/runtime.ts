import type { Bot } from "grammy";
import { CFG, getBotName } from "./config";
import { esc, truncate } from "./format";
import * as oc from "./oc";
import * as state from "./state";
import { dispatchMediaDirectives } from "./mediaBridge";
import { synthesizeSpeechResult } from "./tts";
import { Turn } from "./turn";

export type PromptOpts = { transcript?: string; isVoiceInput?: boolean };
export const activeTurns = new Map<string, Turn>();
export const queues = new Map<number, { text: string; files: string[]; opts?: PromptOpts }[]>();
export const sessionChatCache = new Map<string, string>();
export const permIndex = new Map<string, { sessionID: string; requestID: string; createdAt: number }>();
export const notifiedJobs = new Set<string>();
export const fallbackTried = new Map<string, string[]>();
export const injectedSessions = new Set<string>();
const titledSessions = new Set<string>();
const notifiedTtsNotices = new Set<string>();

const chatLocks = new Map<number, Promise<void>>();

/** Serialize per-chat state mutations (runPrompt, /new, /dir, /sessions) to prevent races. */
export async function withChatLock<T>(chatId: number, fn: () => Promise<T>): Promise<T> {
  const prev = chatLocks.get(chatId) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((r) => {
    release = r;
  });
  chatLocks.set(chatId, prev.then(() => next));
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (chatLocks.get(chatId) === next) chatLocks.delete(chatId);
  }
}

export function chatForSession(sessionId: string): string | null {
  const hit = sessionChatCache.get(sessionId);
  if (hit) return hit;
  const c = state.chatForSession(sessionId);
  if (c) {
    if (sessionChatCache.size > 500) sessionChatCache.clear();
    sessionChatCache.set(sessionId, c);
  }
  return c;
}

export async function ensureSession(chatId: number) {
  const row = state.getChat(chatId);
  const model = row?.model || CFG.defaultModel;
  const agent = row?.agent || CFG.defaultAgent;
  const workdir = row?.workdir || CFG.workdir;
  if (row?.session_id) {
    try {
      const s = await oc.getSession(row.session_id);
      if (s?.id) {
        sessionChatCache.set(s.id, String(chatId));
        return { sessionId: s.id, model, agent, workdir, isNew: false };
      }
    } catch {}
  }
  const s = await oc.createSession({ directory: workdir, model, agent, title: `تليجرام ${chatId}` });
  sessionChatCache.set(s.id, String(chatId));
  state.upsertChat(chatId, { session_id: s.id, model, agent, workdir });
  return { sessionId: s.id, model, agent, workdir, isNew: true };
}

export async function generateSmartTitle(rawPrompt: string): Promise<string> {
  const clean = rawPrompt
    .replace(/\[[\s\S]*?\]/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "محادثة جديدة";
  const fallback = truncate(clean.split(" ").slice(0, 6).join(" "), 38);
  if (!CFG.groqKey) return fallback;
  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${CFG.groqKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "llama-3.1-8b-instant",
        temperature: 0.2,
        max_tokens: 28,
        messages: [
          {
            role: "system",
            content:
              "لخّص طلب المستخدم التالي في عنوان قصير جداً وواضح من 3 إلى 5 كلمات فقط (بنفس لغة الطلب)، بدون علامات تنصيص أو نقاط أو شرح.",
          },
          { role: "user", content: clean.slice(0, 300) },
        ],
      }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return fallback;
    const j: any = await res.json();
    const title = String(j?.choices?.[0]?.message?.content ?? "")
      .replace(/["'«»\n]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return title ? truncate(title, 42) : fallback;
  } catch {
    return fallback;
  }
}

async function ensureSmartSessionTitle(sessionId: string, userText: string) {
  if (titledSessions.has(sessionId)) return;
  titledSessions.add(sessionId);
  if (state.metaGet(`session_title:${sessionId}`)) return;
  const title = await generateSmartTitle(userText);
  state.metaSet(`session_title:${sessionId}`, title);
  await oc.renameSession(sessionId, title).catch(() => {});
}
export async function drainQueue(bot: Bot, chatId: number) {
  const q = queues.get(chatId);
  if (!q?.length) return;
  const row = state.getChat(chatId);
  const sid = row?.session_id;
  if (sid && activeTurns.has(sid)) return;
  const item = q.shift()!;
  if (!q.length) queues.delete(chatId);
  await runPrompt(bot, chatId, item.text, item.files, item.opts);
}

export async function runPrompt(
  bot: Bot,
  chatId: number,
  text: string,
  files: string[] = [],
  opts?: PromptOpts
) {
  return withChatLock(chatId, async () => {
    let sessionId: string;
    try {
      ({ sessionId } = await ensureSession(chatId));
    } catch (e: any) {
      await bot.api.sendMessage(chatId, `⚠️ مقدرتش أجهّز الجلسة: ${e.message}`).catch(() => {});
      return;
    }

    if (activeTurns.has(sessionId)) {
      const q = queues.get(chatId) ?? [];
      q.push({ text, files, opts });
      queues.set(chatId, q);
      await bot.api
        .sendMessage(chatId, `⏳ حاضر يا ريس، حطيته في الطابور (رقم ${q.length}) وهنفذه أول ما أخلص اللي في إيدي.`)
        .catch(() => {});
      return;
    }

    const chatRow = state.getChat(chatId);
    const vMode = chatRow?.voice_mode ?? 0;
    const wantsVoice = vMode === 2 || (vMode === 1 && Boolean(opts?.isVoiceInput));

    let promptToSend = text;
    if (!injectedSessions.has(sessionId)) {
      injectedSessions.add(sessionId);
      const mems = state.listMemories(chatId);
      const systemHint =
        "[ملاحظة نظام: (1) البوت يدعم استقبال الفويسات وإرسال ردود صوتية (ريكوردات). (2) يمكنك إرسال أي صورة أو فيديو أو ملف أو صوت أو لقطة شاشة من جهاز المستخدم إلى تليجرام مباشرة عبر كتابة وسم في سطر مستقل بردك: [TG_SCREENSHOT] أو [TG_PHOTO:/full/path/to/image.png] أو [TG_VIDEO:/full/path/to/video.mp4] أو [TG_DOC:/full/path/to/file] أو [TG_AUDIO:/full/path/to/audio.mp3]. لا تقل أبداً أنك لا تستطيع إرسال صور أو ملفات أو لقطات شاشة.]";
      const memBlock = mems.length
        ? `[ذاكرة دائمة عن المستخدم — التزم بها عند الحاجة:\n${mems.map((m) => `- ${m.content}`).join("\n")}]`
        : "";
      promptToSend = [systemHint, memBlock, text].filter(Boolean).join("\n\n");
    }
    if (wantsVoice) {
      promptToSend = `[ملاحظة: سيتم إرسال ردك كرسالة صوتية — اكتب بالعربية الفصحى الصحيحة أو العامية المصرية الواضحة بأسلوب طبيعي ومختصر مناسب للاستماع، وتجنب أي تعبيرات خليجية أو جداول معقدة.]\n\n${promptToSend}`;
    }

    state.upsertChat(chatId, { last_prompt: text });
    void ensureSmartSessionTitle(sessionId, text).catch(() => {});
    console.log("prompt", chatId, sessionId, JSON.stringify(text.slice(0, 80)));
    const turn = new Turn(bot.api, chatId, sessionId);
    if (opts?.transcript) {
      turn.prefixHtml = `<blockquote expandable>🎤 <b>تفريغ رسالتك:</b>\n${esc(truncate(opts.transcript, 700))}</blockquote>`;
    }
    activeTurns.set(sessionId, turn);
    turn.onFinish = (finalText) => {
      activeTurns.delete(sessionId);
      fallbackTried.delete(sessionId);
      const row = state.getChat(chatId);
      if (finalText && finalText.trim()) {
        void dispatchMediaDirectives(bot, chatId, finalText, row?.workdir || CFG.workdir).catch((e) =>
          console.error("Media bridge failed:", e)
        );
      }
      const curMode = row?.voice_mode ?? 0;
      const shouldSpeak = curMode === 2 || (curMode === 1 && Boolean(opts?.isVoiceInput));
      if (shouldSpeak && finalText && finalText.trim()) {
        void synthesizeSpeechResult(finalText)
          .then(async (voice) => {
            if (!voice) return;
            if (voice.notice) {
              const key = `${chatId}:${voice.notice.slice(0, 60)}`;
              if (!notifiedTtsNotices.has(key)) {
                notifiedTtsNotices.add(key);
                await bot.api
                  .sendMessage(chatId, voice.notice, { parse_mode: "HTML", link_preview_options: { is_disabled: true } })
                  .catch(() => {});
              }
            }
            if (voice.isVoiceNote) await bot.api.sendVoice(chatId, voice.file);
            else await bot.api.sendAudio(chatId, voice.file, { title: getBotName() });
          })
          .catch((e: any) => {
            console.error("TTS failed:", e);
            void bot.api
              .sendMessage(chatId, `⚠️ تعذّر إرسال الرد الصوتي:\n<code>${esc(truncate(e?.message ?? String(e), 250))}</code>`, {
                parse_mode: "HTML",
              })
              .catch(() => {});
          });
      }
      void drainQueue(bot, chatId);
    };
    await turn.start();
    try {
      await oc.sendPrompt(sessionId, promptToSend, files);
    } catch (e: any) {
      await turn.fail(`مقدرتش أبعت الطلب: ${truncate(e.message ?? String(e), 200)}`);
    }
  });
}
