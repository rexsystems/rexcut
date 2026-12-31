import type { ReactNode } from "react";
import type { TextAnim } from "../types";
import { HIGHLIGHT_DEFAULT, WORD_ANIMS } from "../lib/textAnim";
import { ColorField } from "./ColorField";
import { Toggle } from "./Controls";

/** Pop-in, word animation and highlight colour; shared by the Text tab and the captions panel. */
export function TextAnimFields({ value, onChange, heading }: { value: TextAnim | undefined; onChange: (a: TextAnim | undefined) => void; heading?: (text: string) => ReactNode }) {
  const a = value ?? {};
  const put = (patch: Partial<TextAnim>) => {
    const next: TextAnim = { ...a, ...patch };
    if (!next.words) delete next.words;
    if (!next.pop) delete next.pop;
    if (next.words !== "highlight") delete next.color;
    onChange(next.pop || next.words ? next : undefined);
  };
  const current = WORD_ANIMS.find((w) => w.id === (a.words ?? null))!;
  return (
    <>
      {heading?.("Words")}
      <div className="chips" role="group" aria-label="How the words come in">
        {WORD_ANIMS.map((w) => (
          <button key={w.name} className="chip" aria-pressed={(a.words ?? null) === w.id} title={w.hint} onClick={() => put({ words: w.id ?? undefined })}>
            {w.name}
          </button>
        ))}
      </div>
      <p className="muted small">{current.hint}</p>
      {a.words === "highlight" && <ColorField label="Highlight" value={a.color ?? HIGHLIGHT_DEFAULT} onChange={(v) => put({ color: v })} />}
      <Toggle label="Pop in" checked={!!a.pop} onChange={(v) => put({ pop: v })} />
    </>
  );
}
