import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import { InputFile } from "grammy";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CFG, HOME, TMP_DIR } from "./config";

const EDGE_VOICE = "ar-EG-ShakirNeural";
const GROQ_TTS_URL = "https://api.groq.com/openai/v1/audio/speech";
const GROQ_TTS_MODEL = "canopylabs/orpheus-arabic-saudi";
export const GROQ_TERMS_URL = "https://console.groq.com/playground?model=canopylabs%2Forpheus-arabic-saudi";
export const GROQ_ARABIC_VOICES = ["abdullah", "fahad", "sultan", "lulwa", "noura", "aisha"] as const;

export type SpeechResult = {
  file: InputFile;
  isVoiceNote: boolean;
  mimeType: string;
  buffer: Buffer;
  engine: "groq-orpheus" | "edge-tts" | "google-tts";
  notice?: string;
};

/** Strip markdown/code blocks so TTS reads clean natural prose. */
export function prepareSpeechText(md: string, maxChars = 700): string {
  let text = md
    .replace(/```[\s\S]*?```/g, " — يوجد كود برمجي في الرسالة — ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[#>*_~`]/g, "")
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
    "/usr/bin/ffmpeg",
    "/usr/local/bin/ffmpeg",
    "/opt/homebrew/bin/ffmpeg",
  ];
  for (const p of candidates) {
    if (p && existsSync(p)) return p;
  }
  return null;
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

async function synthesizeEdgeMp3(clean: string): Promise<Buffer> {
  const tts = new MsEdgeTTS();
  await tts.setMetadata(EDGE_VOICE, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
  const { audioStream } = tts.toStream(clean);
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Edge TTS timeout")), 10_000);
    audioStream.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
    audioStream.on("end", () => {
      clearTimeout(timer);
      resolve();
    });
    audioStream.on("error", (err: Error) => {
      clearTimeout(timer);
      reject(err);
    });
  });
  return Buffer.concat(chunks);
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

async function transcodeToOggOpus(ffmpegPath: string, buffers: Buffer[], inputExt: "wav" | "mp3"): Promise<Buffer> {
  const jobDir = join(TMP_DIR, `tts-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  mkdirSync(jobDir, { recursive: true });
  try {
    const outPath = join(jobDir, "reply.ogg");
    let args: string[];
    if (buffers.length === 1) {
      const inPath = join(jobDir, `in0.${inputExt}`);
      writeFileSync(inPath, buffers[0]);
      args = [ffmpegPath, "-y", "-i", inPath, "-c:a", "libopus", "-b:a", "32k", "-vbr", "on", "-ac", "1", "-ar", "24000", outPath];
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
        "32k",
        "-vbr",
        "on",
        "-ac",
        "1",
        "-ar",
        "24000",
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

/** Synthesize Arabic speech: clean Fusha (Google TTS) or Egyptian (Edge ar-EG) by default; Saudi Groq Orpheus only if TTS_STYLE=saudi. */
export async function synthesizeSpeechResult(mdText: string, voice = CFG.ttsVoice || "abdullah"): Promise<SpeechResult | null> {
  const clean = prepareSpeechText(mdText);
  if (!clean) return null;

  const ffmpeg = resolveFfmpeg();
  const style = CFG.ttsStyle || "fusha";
  let notice: string | undefined;

  if (style === "saudi" && CFG.groqKey) {
    try {
      const chunks = splitSpeechChunks(clean, 185);
      const wavs = await synthesizeGroqChunks(chunks, voice);
      if (wavs.length) {
        if (ffmpeg) {
          const ogg = await transcodeToOggOpus(ffmpeg, wavs, "wav");
          return { file: new InputFile(ogg, "reply.ogg"), isVoiceNote: true, mimeType: "audio/ogg", buffer: ogg, engine: "groq-orpheus" };
        }
        if (wavs.length === 1) {
          return { file: new InputFile(wavs[0], "reply.wav"), isVoiceNote: false, mimeType: "audio/wav", buffer: wavs[0], engine: "groq-orpheus" };
        }
      }
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      console.error("Groq Orpheus TTS failed:", msg);
      notice = msg.includes("terms acceptance")
        ? `⚠️ لتفعيل صوت Groq Orpheus، افتح الرابط واضغط <b>Accept Terms</b> لمرة واحدة:\n${GROQ_TERMS_URL}`
        : `⚠️ تعذّر صوت Groq (${msg.slice(0, 120)}) — تم التحويل للفصحى.`;
    }
  }

  const tryEdge = async (): Promise<SpeechResult | null> => {
    const mp3 = await synthesizeEdgeMp3(clean);
    if (!mp3.length) return null;
    if (ffmpeg) {
      try {
        const ogg = await transcodeToOggOpus(ffmpeg, [mp3], "mp3");
        return { file: new InputFile(ogg, "reply.ogg"), isVoiceNote: true, mimeType: "audio/ogg", buffer: ogg, engine: "edge-tts", notice };
      } catch {}
    }
    return { file: new InputFile(mp3, "reply.mp3"), isVoiceNote: false, mimeType: "audio/mpeg", buffer: mp3, engine: "edge-tts", notice };
  };

  const tryGoogleFusha = async (): Promise<SpeechResult | null> => {
    const mp3s = await synthesizeGoogleTtsMp3(clean);
    if (!mp3s.length) return null;
    if (ffmpeg) {
      const ogg = await transcodeToOggOpus(ffmpeg, mp3s, "mp3");
      return { file: new InputFile(ogg, "reply.ogg"), isVoiceNote: true, mimeType: "audio/ogg", buffer: ogg, engine: "google-tts", notice };
    }
    const merged = Buffer.concat(mp3s);
    return { file: new InputFile(merged, "reply.mp3"), isVoiceNote: false, mimeType: "audio/mpeg", buffer: merged, engine: "google-tts", notice };
  };

  if (style === "egyptian") {
    try {
      const edge = await tryEdge();
      if (edge) return edge;
    } catch (e: any) {
      console.error("Edge Egyptian TTS failed, falling back to Google Fusha:", e?.message ?? e);
    }
    try {
      const gf = await tryGoogleFusha();
      if (gf) return gf;
    } catch (e: any) {
      console.error("Google Fusha fallback failed:", e?.message ?? e);
    }
    return null;
  }

  // Default: Fusha (Google TTS) -> Edge Egyptian fallback
  try {
    const gf = await tryGoogleFusha();
    if (gf) return gf;
  } catch (e: any) {
    console.error("Google Fusha TTS failed, falling back to Edge TTS:", e?.message ?? e);
  }
  return tryEdge();
}

export async function synthesizeArabicVoice(mdText: string): Promise<InputFile | null> {
  const res = await synthesizeSpeechResult(mdText);
  return res?.file ?? null;
}

/** Fast direct MP3 synthesis for browser <audio> playback (skips ffmpeg OGG transcoding). */
export async function synthesizeBrowserMp3(mdText: string): Promise<{
  buffer: Buffer;
  mimeType: string;
  engine: "google-tts" | "edge-tts";
} | null> {
  const clean = prepareSpeechText(mdText, 450);
  if (!clean) return null;
  try {
    const mp3s = await synthesizeGoogleTtsMp3(clean);
    if (mp3s.length) {
      return { buffer: Buffer.concat(mp3s), mimeType: "audio/mpeg", engine: "google-tts" };
    }
  } catch (e: any) {
    console.error("Browser Google TTS failed:", e?.message ?? e);
  }
  try {
    const mp3 = await synthesizeEdgeMp3(clean);
    if (mp3.length) return { buffer: mp3, mimeType: "audio/mpeg", engine: "edge-tts" };
  } catch (e: any) {
    console.error("Browser Edge TTS failed:", e?.message ?? e);
  }
  return null;
}
