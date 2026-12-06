import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { CFG, HOME } from "./config";
import { parseModel } from "./models";

export type Svc = { url: string; password: string };

export type OcSession = {
  id: string;
  title?: string;
  directory?: string;
  model?: { providerID?: string; id?: string };
  agent?: string;
};

export type OcEvent = {
  type?: string;
  data?: Record<string, any>;
};

let cached: { svc: Svc; at: number } | null = null;
let startingPromise: Promise<boolean> | null = null;

function readSvc(): Svc | null {
  try {
    const j = JSON.parse(readFileSync(CFG.serviceState, "utf8"));
    if (j.url && j.password) return { url: String(j.url), password: String(j.password) };
  } catch {}
  return null;
}

function findCli(): string | null {
  if (CFG.cli && existsSync(CFG.cli)) return CFG.cli;
  const base = join(HOME, ".config/ai.opencode.desktop/cli");
  try {
    const dirs = readdirSync(base)
      .map((d) => join(base, d, process.platform === "win32" ? "opencode-cli.exe" : "opencode-cli"))
      .filter((p) => existsSync(p))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    if (dirs.length) return dirs[0];
  } catch {}
  const candidates =
    process.platform === "win32"
      ? [
          join(HOME, ".opencode/bin/opencode.exe"),
          join(HOME, ".opencode/bin/opencode.cmd"),
          join(HOME, ".bun/bin/opencode.exe"),
          join(process.env.APPDATA || "", "npm/opencode.cmd"),
          join(process.env.LOCALAPPDATA || "", "Programs/OpenCode/opencode.exe"),
          join(process.env.LOCALAPPDATA || "", "Programs/OpenCode/opencode-cli.exe"),
        ]
      : [
          join(HOME, ".opencode/bin/opencode"),
          join(HOME, ".bun/bin/opencode"),
          join(HOME, ".local/bin/opencode"),
          join(HOME, ".npm-global/bin/opencode"),
          "/usr/local/bin/opencode",
          "/usr/bin/opencode",
          "/opt/homebrew/bin/opencode",
          "/opt/OpenCode/opencode",
        ];
  for (const p of candidates) {
    if (p && existsSync(p)) return p;
  }
  const which = Bun.which("opencode");
  return which || null;
}

export async function startService(): Promise<boolean> {
  if (startingPromise) return startingPromise;
  startingPromise = (async () => {
    const cli = findCli();
    if (!cli) return false;
    try {
      const extraPath =
        process.platform === "win32"
          ? `${join(HOME, ".opencode\\bin")};${join(HOME, ".bun\\bin")};${process.env.PATH || ""}`
          : `${join(HOME, ".opencode/bin")}:${join(HOME, ".bun/bin")}:${join(HOME, ".local/bin")}:/opt/homebrew/bin:${process.env.PATH || ""}`;
      const launchCmd =
        process.platform === "win32" && /\.(cmd|bat)$/i.test(cli)
          ? ["cmd", "/c", cli, "service", "start"]
          : [cli, "service", "start"];
      const proc = Bun.spawn(launchCmd, {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        env: { ...process.env, PATH: extraPath },
      });
      const timer = setTimeout(() => {
        try {
          proc.kill();
        } catch {}
      }, 20_000);
      const code = await proc.exited;
      clearTimeout(timer);
      return code === 0;
    } catch {
      return false;
    } finally {
      startingPromise = null;
    }
  })();
  return startingPromise;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function pingSvc(s: Svc): Promise<boolean> {
  try {
    const auth = "Basic " + Buffer.from(`opencode:${s.password}`).toString("base64");
    const res = await fetch(s.url + "/api/session?limit=1", {
      headers: { Authorization: auth },
      signal: AbortSignal.timeout(2000),
    });
    return res.status < 500;
  } catch {
    return false;
  }
}

export async function svc(force = false): Promise<Svc> {
  if (!force && cached && Date.now() - cached.at < 15000) return cached.svc;
  let s = readSvc();
  if (s && (await pingSvc(s))) {
    cached = { svc: s, at: Date.now() };
    return s;
  }

  // Either service.json is missing or stale from before a reboot -> start & poll up to 10s
  cached = null;
  await startService();
  for (let i = 0; i < 20; i++) {
    await sleep(500);
    s = readSvc();
    if (s && (await pingSvc(s))) {
      cached = { svc: s, at: Date.now() };
      return s;
    }
  }

  if (!findCli()) {
    throw new Error("برنامج OpenCode غير مثبت أو غير موجود في PATH. ثبّته من https://opencode.ai ثم أعد تشغيل البوت.");
  }
  throw new Error("تعذّر الاتصال بخدمة OpenCode (ECONNREFUSED) رغم محاولة تشغيلها تلقائياً.");
}

export async function api<T = any>(path: string, init: RequestInit = {}, retry = true, timeoutMs = 15_000): Promise<T> {
  const s = await svc();
  const auth = "Basic " + Buffer.from(`opencode:${s.password}`).toString("base64");
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string> | undefined),
    Authorization: auth,
  };
  const signal = init.signal ?? AbortSignal.timeout(timeoutMs);
  let res: Response;
  try {
    res = await fetch(s.url + path, { ...init, headers, signal });
  } catch (e) {
    if (retry) {
      cached = null;
      await startService();
      await sleep(1800);
      return api(path, init, false, timeoutMs);
    }
    throw e;
  }
  if (res.status === 401 && retry) {
    cached = null;
    await sleep(400);
    return api(path, init, false, timeoutMs);
  }
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new Error(`OpenCode ${res.status}: ${t.slice(0, 400)}`);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export async function createSession(opts: {
  directory: string;
  model: string;
  agent: string;
  title?: string;
}): Promise<OcSession> {
  const m = parseModel(opts.model);
  const r = await api<{ data: OcSession }>("/api/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: opts.title ?? "تليجرام",
      location: { directory: opts.directory },
      model: { providerID: m.provider, id: m.id },
      agent: opts.agent,
    }),
  });
  return r.data;
}

export async function getSession(id: string): Promise<OcSession> {
  const r = await api<{ data: OcSession }>(`/api/session/${encodeURIComponent(id)}`);
  return r.data;
}

export async function renameSession(sessionId: string, title: string) {
  return api(`/api/session/${encodeURIComponent(sessionId)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title }),
  });
}

export async function getSessionMessages(id: string): Promise<any[]> {
  const r = await api<{ data: any[] }>(`/api/session/${encodeURIComponent(id)}/message`);
  return r.data ?? [];
}

export async function sendPrompt(sessionId: string, text: string, files: string[] = [], delivery: "steer" | "queue" = "steer") {
  const body: Record<string, any> = { text, delivery };
  if (files.length) body.files = files.map((uri) => ({ uri }));
  return api(`/api/session/${encodeURIComponent(sessionId)}/prompt`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }, true, 30_000);
}

export async function switchModel(sessionId: string, model: string) {
  const m = parseModel(model);
  return api(`/api/session/${encodeURIComponent(sessionId)}/model`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: { providerID: m.provider, id: m.id } }),
  });
}

export async function switchAgent(sessionId: string, agent: string) {
  return api(`/api/session/${encodeURIComponent(sessionId)}/agent`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agent }),
  });
}

export async function interruptSession(sessionId: string) {
  return api(`/api/session/${encodeURIComponent(sessionId)}/interrupt`, { method: "POST" });
}

export async function listPermissions(sessionId: string) {
  const r = await api<{ data: any[] }>(`/api/session/${encodeURIComponent(sessionId)}/permission`);
  return r.data;
}

export async function replyPermission(sessionId: string, requestId: string, decision: "once" | "always" | "reject") {
  return api(
    `/api/session/${encodeURIComponent(sessionId)}/permission/${encodeURIComponent(requestId)}/reply`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision }),
    }
  );
}

export async function listJobs() {
  const r = await api<{ data: any[] }>("/api/experimental/job");
  return r.data;
}

export async function listSessions(limit = 10): Promise<OcSession[]> {
  const r = await api<{ data: OcSession[] }>(`/api/session?limit=${limit}&order=desc`);
  return r.data;
}

export async function listModels(providerID?: string) {
  const q = providerID ? `?providerID=${encodeURIComponent(providerID)}` : "";
  const r = await api<{ data: any[] }>(`/api/model${q}`);
  return r.data;
}

/** Server-sent events from the shared OpenCode server, auto-reconnecting. */
export async function* events(signal: AbortSignal): AsyncGenerator<OcEvent> {
  let backoff = 500;
  while (!signal.aborted) {
    try {
      const s = await svc();
      const auth = "Basic " + Buffer.from(`opencode:${s.password}`).toString("base64");
      const res = await fetch(s.url + "/api/event", {
        headers: { Authorization: auth, Accept: "text/event-stream" },
        signal,
      });
      if (!res.ok || !res.body) throw new Error(`SSE ${res.status}`);
      backoff = 500;
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true }).replace(/\r\n/g, "\n");
        let idx: number;
        while ((idx = buf.indexOf("\n\n")) >= 0) {
          const raw = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          for (const line of raw.split("\n")) {
            if (!line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (!payload) continue;
            try {
              yield JSON.parse(payload) as OcEvent;
            } catch {}
          }
        }
      }
    } catch (e: any) {
      if (signal.aborted) return;
      cached = null;
      console.warn("SSE disconnected, retrying:", e?.message ?? e);
    }
    await sleep(backoff);
    backoff = Math.min(backoff * 2, 10000);
  }
}
