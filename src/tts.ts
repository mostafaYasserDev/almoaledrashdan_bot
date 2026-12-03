import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import { InputFile } from "grammy";

const VOICE = "ar-EG-ShakirNeural";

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

export async function synthesizeArabicVoice(mdText: string): Promise<InputFile | null> {
  const clean = prepareSpeechText(mdText);
  if (!clean) return null;

  const tts = new MsEdgeTTS();
  await tts.setMetadata(VOICE, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
  const { audioStream } = tts.toStream(clean);
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("TTS timeout")), 20_000);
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
  const buf = Buffer.concat(chunks);
  if (!buf.length) return null;
  return new InputFile(buf, "rashdan.mp3");
}
