import { EdgeTTS } from "@andresaya/edge-tts";
import { InputFile } from "grammy";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CFG, HOME, TMP_DIR } from "./config";

const EDGE_VOICE = "ar-EG-ShakirNeural";
const GROQ_TTS_URL = "https://api.groq.com/openai/v1/audio/speech";
const GROQ_TTS_MODEL = "canopylabs/orpheus-arabic-saudi";
const GEMINI_TTS_URL = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent";
export const GROQ_TERMS_URL = "https://console.groq.com/playground?model=canopylabs%2Forpheus-arabic-saudi";
export const GROQ_ARABIC_VOICES = ["abdullah", "fahad", "sultan", "lulwa", "noura", "aisha"] as const;

export type SpeechResult = {
  file: InputFile;
  isVoiceNote: boolean;
  mimeType: string;
  buffer: Buffer;
  engine: "gemini-tts" | "edge-tts" | "groq-orpheus" | "google-tts";
  notice?: string;
};

/** Strip markdown/code/URLs/emojis and add natural pauses so TTS reads clean Arabic prose. */
export function prepareSpeechText(md: string, maxChars = 700): string {
  let text = md
    .replace(/```[\s\S]*?```/g, " — يوجد كود برمجي في الرسالة — ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "")
    .replace(/[#>*_~`•━═|]/g, " ")
    .replace(/\n+/g, "، ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length > maxChars) {
    text = text.slice(0, maxChars).replace(/\s+\S*$/, "") + "…";
  }
  return text;
}

/** Split text into <= maxChunkChars segments at sentence/word boundaries (for Groq Orpheus 200-char limit). */
export function splitSpeechChunks(text: string, maxChunkChars = 185): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  if (clean.length <= maxChunkChars) return [clean];

  const sentences = clean.split(/(?<=[.!?؟،؛\n])\s+/);
  const chunks: string[] = [];
  let current = "";

  const pushWordWrapped = (segment: string) => {
    for (const word of segment.split(/\s+/)) {
      if (!word) continue;
      if (word.length > maxChunkChars) {
        if (current) {
          chunks.push(current);
          current = "";
        }
        for (let i = 0; i < word.length; i += maxChunkChars) {
          chunks.push(word.slice(i, i + maxChunkChars));
        }
        continue;
      }
      const next = current ? `${current} ${word}` : word;
      if (next.length <= maxChunkChars) {
        current = next;
      } else {
        if (current) chunks.push(current);
        current = word;
      }
    }
  };

  for (const s of sentences) {
    if (!s.trim()) continue;
    const candidate = current ? `${current} ${s}` : s;
    if (candidate.length <= maxChunkChars) {
      current = candidate;
    } else if (s.length <= maxChunkChars) {
      if (current) chunks.push(current);
      current = s;
    } else {
      pushWordWrapped(s);
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export function resolveFfmpeg(): string | null {
  const candidates = [
    Bun.which("ffmpeg"),
    join(HOME, ".local", "bin", "ffmpeg"),
    join(HOME, ".local", "bin", "ffmpeg.exe"),
    join(process.env.LOCALAPPDATA || "", "Microsoft", "WinGet", "Links", "ffmpeg.exe"),
    "/usr/bin/ffmpeg",
    "/usr/local/bin/ffmpeg",
    "/opt/homebrew/bin/ffmpeg",
  ];
  for (const p of candidates) {
    if (p && existsSync(p)) return p;
  }
  return null;
}

async function synthesizeGeminiPcm(clean: string, style: string): Promise<Buffer> {
  if (!CFG.geminiKey) throw new Error("GEMINI_API_KEY not configured");
  const direction =
    style === "egyptian"
      ? "اقرأ النص التالي بصوت بشري مصري دافئ وطبيعي وهادئ:"
      : "اقرأ النص التالي بصوت بشري عربي فصيح واضح ودافئ وطبيعي:";

  const res = await fetch(`${GEMINI_TTS_URL}?key=${encodeURIComponent(CFG.geminiKey)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: `${direction}\n\n${clean}` }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: "Charon" },
          },
        },
      },
    }),
    signal: AbortSignal.timeout(25_000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Gemini TTS ${res.status}: ${errText.slice(0, 220)}`);
  }
  const j: any = await res.json();
  const b64 = j?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  if (!b64) throw new Error("Gemini TTS لم يُرجع بيانات صوتية");
  return Buffer.from(b64, "base64");
}

async function synthesizeGroqChunks(chunks: string[], voice = CFG.ttsVoice || "abdullah"): Promise<Buffer[]> {
  if (!CFG.groqKey) throw new Error("GROQ_API_KEY not configured");
  const out: Buffer[] = [];
  for (const chunk of chunks) {
    const res = await fetch(GROQ_TTS_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${CFG.groqKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: GROQ_TTS_MODEL,
        voice,
        input: chunk,
        response_format: "wav",
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Groq TTS ${res.status}: ${errText.slice(0, 240)}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length) out.push(buf);
  }
  return out;
}

async function synthesizeEdgeMp3Once(clean: string): Promise<Buffer> {
  const tts = new EdgeTTS();
  await tts.synthesize(clean, CFG.edgeVoice || EDGE_VOICE, {
    outputFormat: "audio-24khz-48kbitrate-mono-mp3",
    rate: "-4%",
  });
  return tts.toBuffer();
}

/** Add Arabic diacritics (Tashkeel) and expand numbers/symbols into spoken Arabic words via Groq. */
export async function diacritizeForSpeech(cleanText: string, style: string): Promise<string> {
  if (!CFG.groqKey || !cleanText.trim()) return cleanText;
  try {
    const styleNote =
      style === "egyptian"
        ? "مع الحفاظ على الكلمات المصرية إن وجدت وضبط حركاتها لتُنطق بشكل طبيعي"
        : "بالتشكيل العربي الفصيح الكامل والدقيق (الفتحة والضمة والكسرة والشدة والسكون)";
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${CFG.groqKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "llama-3.3-70b-versatile",
        temperature: 0.1,
        max_tokens: 700,
        messages: [
          {
            role: "system",
            content: [
              `أعد كتابة النص التالي للنطق الصوتي ${styleNote}.`,
              "حوّل الأرقام والنسب المئوية والرموز إلى كلمات عربية منطوقة (مثلاً 50% -> خمسون في المئة).",
              "أضف علامات الوقف المناسبة (، .) وأعد النص المشكول فقط دون أي مقدمة أو شرح.",
            ].join(" "),
          },
          { role: "user", content: cleanText },
        ],
      }),
      signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) return cleanText;
    const j: any = await res.json();
    const out = String(j?.choices?.[0]?.message?.content ?? "").trim();
    return out || cleanText;
  } catch {
    return cleanText;
  }
}

async function synthesizeEdgeMp3(clean: string): Promise<Buffer> {
  try {
    return await synthesizeEdgeMp3Once(clean);
  } catch {
    return await synthesizeEdgeMp3Once(clean);
  }
}

async function synthesizeGoogleTtsMp3(clean: string): Promise<Buffer[]> {
  const chunks = splitSpeechChunks(clean, 175);
  const out: Buffer[] = [];
  for (const chunk of chunks) {
    const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(chunk)}&tl=ar&client=tw-ob`;
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Google TTS ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length) out.push(buf);
  }
  return out;
}

async function transcodeToOggOpus(ffmpegPath: string, buffers: Buffer[], inputExt: "wav" | "mp3" | "pcm"): Promise<Buffer> {
  const jobDir = join(TMP_DIR, `tts-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  mkdirSync(jobDir, { recursive: true });
  try {
    const outPath = join(jobDir, "reply.ogg");
    let args: string[];
    if (inputExt === "pcm") {
      const inPath = join(jobDir, "in0.pcm");
      writeFileSync(inPath, buffers[0]);
      args = [
        ffmpegPath,
        "-y",
        "-f",
        "s16le",
        "-ar",
        "24000",
        "-ac",
        "1",
        "-i",
        inPath,
        "-c:a",
        "libopus",
        "-b:a",
        "64k",
        "-vbr",
        "on",
        "-ar",
        "48000",
        outPath,
      ];
    } else if (buffers.length === 1) {
      const inPath = join(jobDir, `in0.${inputExt}`);
      writeFileSync(inPath, buffers[0]);
      args = [ffmpegPath, "-y", "-i", inPath, "-c:a", "libopus", "-b:a", "64k", "-vbr", "on", "-ac", "1", "-ar", "48000", outPath];
    } else {
      const listLines: string[] = [];
      for (let i = 0; i < buffers.length; i++) {
        const p = join(jobDir, `in${i}.${inputExt}`);
        writeFileSync(p, buffers[i]);
        listLines.push(`file '${p.replace(/'/g, "'\\''")}'`);
      }
      const listPath = join(jobDir, "list.txt");
      writeFileSync(listPath, listLines.join("\n"));
      args = [
        ffmpegPath,
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        listPath,
        "-c:a",
        "libopus",
        "-b:a",
        "64k",
        "-vbr",
        "on",
        "-ac",
        "1",
        "-ar",
        "48000",
        outPath,
      ];
    }
    const proc = Bun.spawn(args, { stdout: "ignore", stderr: "pipe" });
    const exit = await proc.exited;
    if (exit !== 0) {
      const err = await new Response(proc.stderr).text();
      throw new Error(`ffmpeg failed (${exit}): ${err.slice(0, 200)}`);
    }
    return readFileSync(outPath);
  } finally {
    rmSync(jobDir, { recursive: true, force: true });
  }
}

/**
 * Synthesize natural human-sounding Arabic speech:
 * 1) Gemini 2.5 Flash TTS (if GEMINI_API_KEY is configured — studio human quality)
 * 2) Microsoft Edge Neural TTS (free, zero API key — default)
 * 3) Google Translate TTS (last-resort fallback only)
 */
export async function synthesizeSpeechResult(mdText: string, voice = CFG.ttsVoice || "abdullah"): Promise<SpeechResult | null> {
  const rawClean = prepareSpeechText(mdText);
  if (!rawClean) return null;

  const ffmpeg = resolveFfmpeg();
  const style = CFG.ttsStyle || "fusha";
  const clean = await diacritizeForSpeech(rawClean, style);
  let notice: string | undefined;

  if (style === "saudi" && CFG.groqKey) {
    try {
      const chunks = splitSpeechChunks(clean, 185);
      const wavs = await synthesizeGroqChunks(chunks, voice);
      if (wavs.length && ffmpeg) {
        const ogg = await transcodeToOggOpus(ffmpeg, wavs, "wav");
        return { file: new InputFile(ogg, "reply.ogg"), isVoiceNote: true, mimeType: "audio/ogg", buffer: ogg, engine: "groq-orpheus" };
      }
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      console.error("Groq Orpheus TTS failed:", msg);
      notice = msg.includes("terms acceptance")
        ? `⚠️ لتفعيل صوت Groq Orpheus، افتح الرابط واضغط <b>Accept Terms</b> لمرة واحدة:\n${GROQ_TERMS_URL}`
        : `⚠️ تعذّر صوت Groq (${msg.slice(0, 120)}) — تم التحويل للمحرك البديل.`;
    }
  }

  // 1. Gemini 2.5 Flash TTS (free tier with GEMINI_API_KEY — highest natural human quality)
  if (CFG.geminiKey && ffmpeg) {
    try {
      const pcm = await synthesizeGeminiPcm(clean, style);
      if (pcm.length) {
        const ogg = await transcodeToOggOpus(ffmpeg, [pcm], "pcm");
        return { file: new InputFile(ogg, "reply.ogg"), isVoiceNote: true, mimeType: "audio/ogg", buffer: ogg, engine: "gemini-tts", notice };
      }
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      console.error("Gemini TTS failed, falling back to Edge Neural:", msg);
      notice = `⚠️ تعذّر Gemini TTS (${msg.slice(0, 110)}) — تم التحويل إلى Edge Neural.`;
    }
  }

  // 2. Microsoft Edge Neural TTS (default free engine, zero key required)
  try {
    const mp3 = await synthesizeEdgeMp3(clean);
    if (mp3.length) {
      if (ffmpeg) {
        try {
          const ogg = await transcodeToOggOpus(ffmpeg, [mp3], "mp3");
          return { file: new InputFile(ogg, "reply.ogg"), isVoiceNote: true, mimeType: "audio/ogg", buffer: ogg, engine: "edge-tts", notice };
        } catch {}
      }
      return { file: new InputFile(mp3, "reply.mp3"), isVoiceNote: false, mimeType: "audio/mpeg", buffer: mp3, engine: "edge-tts", notice };
    }
  } catch (e: any) {
    const msg = String(e?.message ?? e);
    console.error("Edge Neural TTS failed, falling back to Google TTS:", msg);
    notice = notice || `⚠️ تعذّر Edge Neural TTS (${msg.slice(0, 100)}) — تم التحويل مؤقتاً للاحتياطي.`;
  }

  // 3. Last-resort fallback: Google Translate TTS
  const mp3s = await synthesizeGoogleTtsMp3(clean);
  if (!mp3s.length) return null;
  if (ffmpeg) {
    try {
      const ogg = await transcodeToOggOpus(ffmpeg, mp3s, "mp3");
      return { file: new InputFile(ogg, "reply.ogg"), isVoiceNote: true, mimeType: "audio/ogg", buffer: ogg, engine: "google-tts", notice };
    } catch {}
  }
  const merged = Buffer.concat(mp3s);
  return { file: new InputFile(merged, "reply.mp3"), isVoiceNote: false, mimeType: "audio/mpeg", buffer: merged, engine: "google-tts", notice };
}

export async function synthesizeArabicVoice(mdText: string): Promise<InputFile | null> {
  const res = await synthesizeSpeechResult(mdText);
  return res?.file ?? null;
}
