import { describe, expect, test } from "bun:test";
import { inferMediaKind, parseMediaDirectives } from "../src/mediaBridge";

describe("mediaBridge", () => {
  test("parseMediaDirectives extracts photo, video, doc, audio, and screenshot tags", () => {
    const raw = [
      "تفضل الصورة والفيديو:",
      "[TG_PHOTO:/tmp/a.png]",
      '[TG_VIDEO:"/tmp/clip.mp4"]',
      "[TG_DOC:~/notes.pdf]",
      "[TG_AUDIO:/tmp/sound.mp3]",
      "[TG_SCREENSHOT]",
    ].join("\n");

    const res = parseMediaDirectives(raw);
    expect(res.directives).toEqual([
      { kind: "photo", path: "/tmp/a.png" },
      { kind: "video", path: "/tmp/clip.mp4" },
      { kind: "doc", path: "~/notes.pdf" },
      { kind: "audio", path: "/tmp/sound.mp3" },
      { kind: "screenshot" },
    ]);
    expect(res.cleanText).toBe("تفضل الصورة والفيديو:");
  });

  test("inferMediaKind detects image, video, audio, voice, and document extensions", () => {
    expect(inferMediaKind("photo.JPG")).toBe("photo");
    expect(inferMediaKind("demo.mp4")).toBe("video");
    expect(inferMediaKind("track.mp3")).toBe("audio");
    expect(inferMediaKind("note.ogg")).toBe("voice");
    expect(inferMediaKind("report.pdf")).toBe("doc");
  });
});
