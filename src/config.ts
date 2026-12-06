import { readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir, tmpdir } from "node:os";

export const HOME = homedir();
export const APP_DIR = resolve(import.meta.dir, "..");
export const TMP_DIR = join(tmpdir(), "opencode-telegram");

function parseEnv(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[m[1]] = v;
  }
  return out;
}

const env = parseEnv(join(APP_DIR, ".env"));
const csv = (s?: string) => (s ?? "").split(",").map((x) => x.trim()).filter(Boolean);

const DEFAULT_MODELS = [
  "opencode/deepseek-v4.1-flash-free",
  "opencode/hy4-flash-free",
  "opencode/seaglass-alpha-free",
  "opencode/nemotron-3.5-lightning-free",
  "google/gemini-flash-lite-latest",
  "google/gemini-4-hydrogen",
  "ollama/qwen2.5-coder:3b",
];

const DEFAULT_AGENTS = ["assistant", "build", "plan", "general", "explore"];

const isTest = process.env.NODE_ENV === "test" || process.argv.some((a) => a.endsWith(".test.ts"));
export const DB_PATH = process.env.DB_PATH || env.DB_PATH || (isTest ? ":memory:" : join(APP_DIR, "state.db"));

export const CFG = {
  token: env.TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || "",
  allowed: csv(env.ALLOWED_USERS || process.env.ALLOWED_USERS).map(Number).filter(Boolean),
  workdir: env.WORKDIR || HOME,
  defaultModel: env.DEFAULT_MODEL || "opencode/deepseek-v4.1-flash-free",
  defaultAgent: env.DEFAULT_AGENT || "assistant",
  agents: csv(env.AGENTS).length ? csv(env.AGENTS) : DEFAULT_AGENTS,
  botName: env.BOT_NAME || process.env.BOT_NAME || "",
  ownerName: env.OWNER_NAME || process.env.OWNER_NAME || "صاحب البوت",
  persona:
    env.BOT_PERSONA ||
    process.env.BOT_PERSONA ||
    "ودود وعملي يمزج بين الفصحى المبسطة واللهجة اللطيفة",
  groqKey: env.GROQ_API_KEY || "",
  geminiKey: env.GEMINI_API_KEY || process.env.GEMINI_API_KEY || "",
  localWhisperBin: env.LOCAL_WHISPER_BIN || "",
  localWhisperModel: env.LOCAL_WHISPER_MODEL || "",
  ttsStyle: (env.TTS_STYLE || "fusha") as "fusha" | "egyptian" | "saudi",
  ttsVoice: env.TTS_VOICE || "abdullah",
  edgeVoice: (env.EDGE_VOICE || "ar-EG-SalmaNeural") as "ar-EG-SalmaNeural" | "ar-EG-ShakirNeural" | "ar-SY-LaithNeural",
  models: csv(env.MODELS).length ? csv(env.MODELS) : DEFAULT_MODELS,
  fallbacks: csv(env.FALLBACKS).length
    ? csv(env.FALLBACKS)
    : DEFAULT_MODELS.slice(1),
  serviceState:
    env.OPENCODE_SERVICE_STATE || join(HOME, ".local/state/opencode/service.json"),
  cli: env.OPENCODE_CLI || "",
};

export function setDetectedBotName(name: string) {
  if (!CFG.botName && name.trim()) CFG.botName = name.trim();
}

export function getBotName(): string {
  return CFG.botName || "المساعد";
}

export function getOwnerName(): string {
  return CFG.ownerName || "صاحب البوت";
}

export function setTtsStyle(style: "fusha" | "egyptian" | "saudi") {
  CFG.ttsStyle = style;
}

export function setEdgeVoice(v: "ar-EG-SalmaNeural" | "ar-EG-ShakirNeural" | "ar-SY-LaithNeural") {
  CFG.edgeVoice = v;
}
