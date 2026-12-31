/**
 * The RexCut mark: an R that is also a T. rex. The bowl is the skull, the counter the eye,
 * and the leg is the jaw, cut loose from the stem.
 * Same paths as assets/logo.svg and assets/icon.svg.
 */
const MARK = "M4 5H37L42 10.5H51L60 19V33L53 43.5L46 33L39 43.5L32 33H19V59H4ZM28 14.5V24H43ZM24 38H28.5L37 48.5H54L60 59H40.5L24 42Z";
/** One fang and wider gaps, so the mark stays open at 24px and below. */
const MARK_SMALL = "M3 4H43L60 17V32L51 45L43 32H20V60H3ZM29 14V22.5H44ZM26 38H33L41 48H53L61 60H40.5L26 42Z";

export function BrandMark({ size = 20 }: { size?: number }) {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="0 0 64 64" fillRule="evenodd" aria-hidden="true" focusable="false">
      <path d={size <= 24 ? MARK_SMALL : MARK} />
    </svg>
  );
}

/** The full name, with the mark as its first letter. */
export function Logo({ height = 24 }: { height?: number }) {
  return (
    <svg className="logo" width={(height * 308) / 64} height={height} viewBox="0 0 308 64" fillRule="evenodd" role="img" aria-label="RexCut">
      <path className="logo-mark" d={MARK} />
      <path d="M67 5H106L102 17.5H81.5V26H100V37H81.5V46.5H102L106 59H67Z" />
      <path d="M110 5H126.5L135 20.5L143.5 5H160L144 32L160 59H143.5L135 43.5L126.5 59H110L126 32Z" />
      <path d="M175 5H205L201 17.5H181.5L178.5 20.5V43.5L181.5 46.5H201L205 59H175L164 48V16Z" />
      <path d="M212 5H226.5V43.5L229.5 46.5H237.5L240.5 43.5V5H255V48L244 59H223L212 48Z" />
      <path d="M262 5H304V17.5H290.5V59H276V17.5H262Z" />
    </svg>
  );
}
