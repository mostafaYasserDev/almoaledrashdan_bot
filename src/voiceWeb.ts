import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { APP_DIR, CFG, getBotName, HOME, TMP_DIR } from "./config";
import * as oc from "./oc";
import { ensureSession } from "./runtime";
import { transcribe } from "./handlers/media";
import { synthesizeSpeechResult } from "./tts";

type ActiveLiveServer = {
  server: ReturnType<typeof Bun.serve>;
  tunnelProc: ReturnType<typeof Bun.spawn> | null;
  token: string;
  localUrl: string;
  tunnelUrl: string | null;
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

async function startCloudflaredTunnel(port: number): Promise<{ proc: ReturnType<typeof Bun.spawn>; url: string | null }> {
  const bin = resolveCloudflared();
  if (!bin) return { proc: null as any, url: null };
  const proc = Bun.spawn([bin, "tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const url = await new Promise<string | null>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, 10_000);

    const scanStream = async (stream: ReadableStream<Uint8Array> | null) => {
      if (!stream) return;
      const reader = stream.getReader();
      const dec = new TextDecoder();
      while (!settled) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = dec.decode(value);
        const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
        if (m) {
          settled = true;
          clearTimeout(timer);
          resolve(m[0]);
          break;
        }
      }
    };
    void scanStream(proc.stderr);
    void scanStream(proc.stdout);
  });
  return { proc, url };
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
    await new Promise((r) => setTimeout(r, 400));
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
  token: string;
}> {
  if (activeLive) {
    clearTimeout(activeLive.idleTimer);
    activeLive.idleTimer = setTimeout(stopLiveVoiceSession, 30 * 60_000);
    return {
      localUrl: activeLive.localUrl,
      tunnelUrl: activeLive.tunnelUrl,
      token: activeLive.token,
    };
  }

  const token = randomBytes(18).toString("hex");
  const htmlTemplate = readFileSync(join(APP_DIR, "src", "voice.html"), "utf8");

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
          if (ct.includes("multipart/form-data")) {
            const form = await req.formData();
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
          }

          if (!userText) {
            return Response.json({ transcript: "", reply: "", error: "لم أتمكن من التقاط كلام واضح." }, { status: 400 });
          }

          const { sessionId } = await ensureSession(chatId);
          const before = (await oc.getSessionMessages(sessionId).catch(() => [])).length;
          const voicePrompt = `[محادثة صوتية حية — أجب بالعربية الفصحى الصحيحة أو العامية المصرية الواضحة بأسلوب طبيعي ومختصر في جملتين أو ثلاث مناسبة للنطق الصوتي دون أكواد أو جداول أو تعبيرات خليجية]\n\n${userText}`;
          await oc.sendPrompt(sessionId, voicePrompt);
          const reply = (await waitForAssistantReply(sessionId, before)) || "حاضر، تمام.";
          let speech = null;
          let ttsNotice: string | undefined;
          try {
            speech = await synthesizeSpeechResult(reply);
            ttsNotice = speech?.notice;
          } catch (ttsErr: any) {
            ttsNotice = `⚠️ تعذّر توليد صوت الخادم (${ttsErr?.message ?? String(ttsErr)}) — تم تفعيل نطق المتصفح.`;
          }

          return Response.json({
            transcript: userText,
            reply,
            audioBase64: speech ? speech.buffer.toString("base64") : null,
            mimeType: speech?.mimeType ?? null,
            engine: speech?.engine ?? null,
            notice: ttsNotice ?? null,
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
  const { proc: tunnelProc, url: rawTunnel } = await startCloudflaredTunnel(server.port!);
  const tunnelUrl = rawTunnel ? `${rawTunnel}/?token=${token}` : null;

  activeLive = {
    server,
    tunnelProc: tunnelProc ?? null,
    token,
    localUrl,
    tunnelUrl,
    idleTimer: setTimeout(stopLiveVoiceSession, 30 * 60_000),
  };

  return { localUrl, tunnelUrl, token };
}
