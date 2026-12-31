/** Subtitles in the SubRip (.srt) and WebVTT (.vtt) formats. */
export interface Cue {
  start: number;
  end: number;
  text: string;
}

const TIME = /(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})/;

function seconds(s: string): number | null {
  const m = s.match(TIME);
  return m ? +(m[1] ?? 0) * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, "0") / 1000 : null;
}

function stamp(t: number): string {
  const ms = Math.max(0, Math.round(t * 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(Math.floor(ms / 3600000))}:${two(Math.floor(ms / 60000) % 60)}:${two(Math.floor(ms / 1000) % 60)},${String(ms % 1000).padStart(3, "0")}`;
}

export function toSrt(cues: Cue[]): string {
  return [...cues]
    .sort((a, b) => a.start - b.start)
    .map((c, i) => `${i + 1}\n${stamp(c.start)} --> ${stamp(c.end)}\n${c.text.replace(/\n\s*\n/g, "\n").trim()}\n`)
    .join("\n");
}

/** Reads .srt and .vtt. Formatting tags are dropped; cues without a readable time are skipped. */
export function parseSubtitles(text: string): Cue[] {
  const out: Cue[] = [];
  for (const block of text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split(/\n[ \t]*\n/)) {
    const lines = block.split("\n");
    const at = lines.findIndex((l) => l.includes("-->"));
    if (at < 0) continue;
    const [a, b] = lines[at].split("-->");
    const start = seconds(a);
    const end = seconds(b);
    const body = lines
      .slice(at + 1)
      .join("\n")
      .replace(/<[^>]*>|\{\\[^}]*\}/g, "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&")
      .trim();
    if (start !== null && end !== null && end > start && body) out.push({ start, end, text: body });
  }
  return out.sort((x, y) => x.start - y.start);
}
