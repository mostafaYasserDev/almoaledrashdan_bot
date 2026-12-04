import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { APP_DIR, CFG, getBotName, getOwnerName, HOME, TMP_DIR } from "./config";
import * as oc from "./oc";
import { ensureSession } from "./runtime";
import { transcribe } from "./handlers/media";
import * as state from "./state";
import { synthesizeBrowserMp3 } from "./tts";

type ActiveLiveServer = {
  server: ReturnType<typeof Bun.serve>;
  tunnelProc: ReturnType<typeof Bun.spawn> | null;
  token: string;
  localUrl: string;
  tunnelUrl: string | null;
  tunnelError: string | null;
  history: Array<{ role: "user" | "assistant"; content: string }>;
  idleTimer: ReturnType<typeof setTimeout>;
};

let activeLive: ActiveLiveServer | null = null;

function resolveCloudflared(): string | null {
  const candidates = [
    Bun.which("cloudflared"),
    join(HOME, ".local", "bin", "cloudflared"),
    "/usr/local/bin/cloudflared",
    "/opt/homebrew/bin/cloudflared",
  ];
  for (const p of candidates) {
    if (p && existsSync(p)) return p;
  }
  return null;
}

async function startCloudflaredTunnel(port: number): Promise<{
  proc: ReturnType<typeof Bun.spawn> | null;
  url: string | null;
  error: string | null;
}> {
  const bin = resolveCloudflared();
  if (!bin) {
    return { proc: null, url: null, error: "أداة cloudflared غير مثبتة" };
  }
  const proc = Bun.spawn(
    [bin, "tunnel", "--no-autoupdate", "--protocol", "http2", "--url", `http://127.0.0.1:${port}`],
    { stdout: "pipe", stderr: "pipe" }
  );

  let tailLogs = "";
  const result = await new Promise<{ url: string | null; error: string | null }>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve({ url: null, error: "انتهت مهلة انتظار نفق cloudflared (20 ثانية)" });
      }
    }, 20_000);

    const scanStream = async (stream: ReadableStream<Uint8Array> | null) => {
      if (!stream) return;
      const reader = stream.getReader();
      const dec = new TextDecoder();
      while (!settled) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = dec.decode(value);
        tailLogs = (tailLogs + text).slice(-600);
        const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
        if (m) {
          settled = true;
          clearTimeout(timer);
          resolve({ url: m[0], error: null });
          break;
        }
      }
    };
    void scanStream(proc.stderr);
    void scanStream(proc.stdout);
    void proc.exited.then((code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ url: null, error: `توقف cloudflared (${code}): ${tailLogs.trim().slice(-180)}` });
      }
    });
  });

  if (!result.url) {
    try {
      proc.kill();
    } catch {}
    return { proc: null, url: null, error: result.error };
  }
  return { proc, url: result.url, error: null };
}

function extractAssistantText(msg: any): string {
  if (!msg || !Array.isArray(msg.parts)) return "";
  return msg.parts
    .filter((p: any) => p?.type === "text" && typeof p?.text === "string")
    .map((p: any) => p.text)
    .join("\n")
    .trim();
}

async function waitForAssistantReply(sessionId: string, prevCount: number, timeoutMs = 45_000): Promise<string> {
  const started = Date.now();
  let lastText = "";
  let stableTicks = 0;
  while (Date.now() - started < timeoutMs) {
    await new Promise((r) => setTimeout(r, 350));
    const msgs = await oc.getSessionMessages(sessionId).catch(() => []);
    const recent = msgs.slice(prevCount);
    const assistant = [...recent].reverse().find((m: any) => m?.info?.role === "assistant");
    if (!assistant) continue;
    const text = extractAssistantText(assistant);
    if (assistant?.info?.time?.completed && text) return text;
    if (text && text === lastText) {
      stableTicks++;
      if (stableTicks >= 3) return text;
    } else {
      lastText = text;
      stableTicks = 0;
    }
  }
  return lastText;
}

async function fastGroqVoiceReply(
  chatId: number,
  userText: string,
  history: Array<{ role: "user" | "assistant"; content: string }>
): Promise<string> {
  if (!CFG.groqKey) throw new Error("GROQ_API_KEY missing");
  const mems = state.listMemories(chatId).slice(0, 8);
  const memNote = mems.length ? `\nمعلومات محفوظة عن المستخدم:\n${mems.map((m) => `- ${m.content}`).join("\n")}` : "";
  const systemPrompt = [
    `أنت "${getBotName()}"، المساعد الشخصي لـ "${getOwnerName()}".`,
    `شخصيتك: ${CFG.persona}.`,
    "أنت الآن في محادثة صوتية حية ومباشرة.",
    "أجب بالعربية الفصحى الصحيحة أو العامية المصرية الواضحة بأسلوب طبيعي ومختصر (جملتان إلى ثلاث جمل قصيرة) مناسب للاستماع.",
    "ممنوع استخدام الرموز البرمجية أو الجداول أو اللهجة الخليجية.",
    memNote,
  ]
    .filter(Boolean)
    .join("\n");

  const messages = [
    { role: "system", content: systemPrompt },
    ...history.slice(-10),
    { role: "user", content: userText },
  ];

  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${CFG.groqKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "llama-3.3-70b-versatile",
      messages,
      temperature: 0.65,
      max_tokens: 240,
    }),
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw new Error(`Groq Chat ${res.status}: ${err.slice(0, 180)}`);
  }
  const j: any = await res.json();
  const reply = String(j?.choices?.[0]?.message?.content ?? "").trim();
  if (!reply) throw new Error("رد فارغ من Groq");
  history.push({ role: "user", content: userText }, { role: "assistant", content: reply });
  if (history.length > 20) history.splice(0, history.length - 20);
  return reply;
}

export function stopLiveVoiceSession() {
  if (!activeLive) return false;
  clearTimeout(activeLive.idleTimer);
  try {
    activeLive.tunnelProc?.kill();
  } catch {}
  try {
    activeLive.server.stop(true);
  } catch {}
  activeLive = null;
  return true;
}

export async function startLiveVoiceSession(chatId: number): Promise<{
  localUrl: string;
  tunnelUrl: string | null;
  tunnelError: string | null;
  token: string;
}> {
  if (activeLive) {
    clearTimeout(activeLive.idleTimer);
    activeLive.idleTimer = setTimeout(stopLiveVoiceSession, 30 * 60_000);
    // Retry tunnel if previous attempt failed
    if (!activeLive.tunnelUrl) {
      const t = await startCloudflaredTunnel(activeLive.server.port!);
      activeLive.tunnelProc = t.proc;
      activeLive.tunnelUrl = t.url ? `${t.url}/?token=${activeLive.token}` : null;
      activeLive.tunnelError = t.error;
    }
    return {
      localUrl: activeLive.localUrl,
      tunnelUrl: activeLive.tunnelUrl,
      tunnelError: activeLive.tunnelError,
      token: activeLive.token,
    };
  }

  const token = randomBytes(18).toString("hex");
  const htmlTemplate = readFileSync(join(APP_DIR, "src", "voice.html"), "utf8");
  const history: Array<{ role: "user" | "assistant"; content: string }> = [];

  const resetIdle = () => {
    if (!activeLive) return;
    clearTimeout(activeLive.idleTimer);
    activeLive.idleTimer = setTimeout(stopLiveVoiceSession, 30 * 60_000);
  };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 120,
    async fetch(req) {
      const url = new URL(req.url);
      const qToken = url.searchParams.get("token") || req.headers.get("x-voice-token") || "";
      if (qToken !== token) {
        return new Response("Unauthorized", { status: 401 });
      }
      resetIdle();

      if (req.method === "GET" && url.pathname === "/") {
        const html = htmlTemplate
          .replace(/__BOT_NAME__/g, getBotName())
          .replace(/__TOKEN__/g, token);
        return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
      }

      if (req.method === "POST" && url.pathname === "/api/turn") {
        let tmpAudioPath: string | null = null;
        try {
          const ct = req.headers.get("content-type") || "";
          let userText = "";
          let engineMode = "fast";

          if (ct.includes("multipart/form-data")) {
            const form = await req.formData();
            engineMode = String(form.get("mode") ?? "fast");
            const file = form.get("audio");
            if (file && typeof file !== "string") {
              const mime = file.type || "audio/webm";
              const ext = mime.includes("mp4") || mime.includes("m4a")
                ? ".mp4"
                : mime.includes("ogg")
                  ? ".ogg"
                  : mime.includes("wav")
                    ? ".wav"
                    : ".webm";
              const arr = Buffer.from(await file.arrayBuffer());
              tmpAudioPath = join(TMP_DIR, `live-${Date.now()}${ext}`);
              writeFileSync(tmpAudioPath, arr);
              userText = await transcribe(tmpAudioPath, `voice${ext}`, mime);
            } else {
              userText = String(form.get("text") ?? "").trim();
            }
          } else {
            const body: any = await req.json().catch(() => ({}));
            userText = String(body.text ?? "").trim();
            engineMode = String(body.mode ?? "fast");
          }

          if (!userText) {
            return Response.json({ transcript: "", reply: "", error: "لم أتمكن من التقاط كلام واضح." }, { status: 400 });
          }

          let reply = "";
          let brainNotice: string | null = null;

          if (engineMode === "fast" && CFG.groqKey) {
            try {
              reply = await fastGroqVoiceReply(chatId, userText, history);
            } catch (e: any) {
              console.error("Fast Groq voice failed, falling back to OpenCode:", e?.message ?? e);
              brainNotice = `⚠️ تعذّر الوضع السريع (${String(e?.message ?? e).slice(0, 100)}) — تم التحويل إلى OpenCode.`;
            }
          }

          if (!reply) {
            const { sessionId } = await ensureSession(chatId);
            const before = (await oc.getSessionMessages(sessionId).catch(() => [])).length;
            const voicePrompt = `[محادثة صوتية حية — أجب بالعربية الفصحى الصحيحة أو العامية المصرية الواضحة بأسلوب طبيعي ومختصر في جملتين أو ثلاث مناسبة للنطق الصوتي دون أكواد أو جداول أو تعبيرات خليجية]\n\n${userText}`;
            await oc.sendPrompt(sessionId, voicePrompt);
            reply = (await waitForAssistantReply(sessionId, before)) || "حاضر، تمام.";
          }

          let speech = null;
          let ttsNotice: string | null = brainNotice;
          try {
            speech = await synthesizeBrowserMp3(reply);
          } catch (ttsErr: any) {
            ttsNotice = `⚠️ تعذّر توليد صوت الخادم (${ttsErr?.message ?? String(ttsErr)}) — تم تفعيل نطق المتصفح.`;
          }

          return Response.json({
            transcript: userText,
            reply,
            audioBase64: speech ? speech.buffer.toString("base64") : null,
            mimeType: speech?.mimeType ?? null,
            engine: speech?.engine ?? null,
            notice: ttsNotice,
          });
        } catch (e: any) {
          return Response.json({ error: e?.message ?? String(e) }, { status: 500 });
        } finally {
          if (tmpAudioPath) {
            try {
              unlinkSync(tmpAudioPath);
            } catch {}
          }
        }
      }

      if (req.method === "POST" && url.pathname === "/api/stop") {
        setTimeout(stopLiveVoiceSession, 100);
        return Response.json({ ok: true });
      }

      return new Response("Not Found", { status: 404 });
    },
  });

  const localUrl = `http://127.0.0.1:${server.port}/?token=${token}`;
  const t = await startCloudflaredTunnel(server.port!);
  const tunnelUrl = t.url ? `${t.url}/?token=${token}` : null;

  activeLive = {
    server,
    tunnelProc: t.proc,
    token,
    localUrl,
    tunnelUrl,
    tunnelError: t.error,
    history,
    idleTimer: setTimeout(stopLiveVoiceSession, 30 * 60_000),
  };

  return { localUrl, tunnelUrl, tunnelError: t.error, token };
}
