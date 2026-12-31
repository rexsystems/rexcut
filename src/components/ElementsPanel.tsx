import { SHAPES, STICKERS } from "../engine/shapes";
import { useStore } from "../store";
import type { ShapeStyle } from "../types";
import { ShapeThumb } from "./ClipEffects";

const sticker = (glyph: string): ShapeStyle => ({ type: "emoji", glyph, w: 260, h: 260, fill: null, stroke: 0, strokeColor: "#000000" });

/** Shapes, stickers and areas that hide something: everything that goes on top of the picture and is not text. */
export function ElementsPanel() {
  const { addShape, addBlur } = useStore.getState();
  return (
    <div className="lib-scroll">
      <div className="lib-head">
        <h2>Elements</h2>
      </div>
      <p className="muted small lib-hint">Click one to add it at the playhead, then drag it into place on the picture.</p>

      <h3 className="lib-sub">Hide something</h3>
      <div className="hide-grid">
        <button className="filter-card" onClick={() => addBlur("blur")}>
          <span className="hide-thumb blur" aria-hidden="true">
            <span>@name</span>
          </span>
          <span className="filter-name">Blur</span>
        </button>
        <button className="filter-card" onClick={() => addBlur("pixelate")}>
          <span className="hide-thumb pixels" aria-hidden="true" />
          <span className="filter-name">Pixelate</span>
        </button>
      </div>

      <h3 className="lib-sub">Shapes</h3>
      <ul className="shape-grid">
        {SHAPES.map((s) => (
          <li key={s.type}>
            <button className="shape-btn" onClick={() => addShape(s.style)} aria-label={`Add ${s.name}`} title={s.name}>
              <ShapeThumb style={s.style} size={44} />
            </button>
          </li>
        ))}
      </ul>

      <h3 className="lib-sub">Stickers</h3>
      <ul className="shape-grid">
        {STICKERS.map((g) => (
          <li key={g}>
            <button className="shape-btn" onClick={() => addShape(sticker(g))} aria-label={`Add sticker ${g}`}>
              <span className="sticker">{g}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
