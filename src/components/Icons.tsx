import type { ReactNode, SVGProps } from "react";

/** Small hand-drawn icon set: 16px grid, 1.5px strokes, matching the editor's thin chrome. */
function Svg({ children, ...p }: SVGProps<SVGSVGElement> & { children: ReactNode }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...p}>
      {children}
    </svg>
  );
}

export const IconPlay = () => (
  <Svg>
    <path d="M4.5 2.8v10.4L13 8z" fill="currentColor" stroke="none" />
  </Svg>
);
export const IconPause = () => (
  <Svg>
    <path d="M5 3v10M11 3v10" strokeWidth="2.4" />
  </Svg>
);
export const IconFrameBack = () => (
  <Svg>
    <path d="M3.5 3v10M12.5 3.5 6.5 8l6 4.5z" />
  </Svg>
);
export const IconFrameForward = () => (
  <Svg>
    <path d="M12.5 3v10M3.5 3.5 9.5 8l-6 4.5z" />
  </Svg>
);
export const IconSplit = () => (
  <Svg>
    <path d="M8 1.5v13M3 5 1.5 8 3 11M13 5l1.5 3L13 11M5 8h-3.5M11 8h3.5" />
  </Svg>
);
export const IconTrash = () => (
  <Svg>
    <path d="M2.5 4.5h11M6 4.5V2.8h4v1.7M4 4.5l.7 9h6.6l.7-9M6.6 7v4M9.4 7v4" />
  </Svg>
);
export const IconUndo = () => (
  <Svg>
    <path d="M5 3 2 6l3 3M2 6h7.5a4 4 0 0 1 0 8H6" />
  </Svg>
);
export const IconRedo = () => (
  <Svg>
    <path d="m11 3 3 3-3 3M14 6H6.5a4 4 0 0 0 0 8H10" />
  </Svg>
);
export const IconPlus = () => (
  <Svg>
    <path d="M8 3v10M3 8h10" />
  </Svg>
);
export const IconImport = () => (
  <Svg>
    <path d="M8 2v8M4.8 6.8 8 10l3.2-3.2M2.5 10.5v2.5h11v-2.5" />
  </Svg>
);
export const IconText = () => (
  <Svg>
    <path d="M3 4V2.8h10V4M8 2.8v10.4M6 13.2h4" />
  </Svg>
);
export const IconFilm = () => (
  <Svg>
    <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
    <path d="M5 2.5v11M11 2.5v11M2 6h3M2 10h3M11 6h3M11 10h3" />
  </Svg>
);
export const IconMusic = () => (
  <Svg>
    <path d="M6 12V3.5l7-1.5v8.5" />
    <circle cx="4.3" cy="12" r="1.8" />
    <circle cx="11.3" cy="10.5" r="1.8" />
  </Svg>
);
export const IconEye = () => (
  <Svg>
    <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" />
    <circle cx="8" cy="8" r="2" />
  </Svg>
);
export const IconEyeOff = () => (
  <Svg>
    <path d="M2 2l12 12M6.4 3.7A6.6 6.6 0 0 1 8 3.5C12 3.5 14.5 8 14.5 8a12 12 0 0 1-1.9 2.5M10 11.9a5.8 5.8 0 0 1-2 .6C4 12.5 1.5 8 1.5 8a12 12 0 0 1 2.8-3.2" />
  </Svg>
);
export const IconVolume = () => (
  <Svg>
    <path d="M2.5 6v4h2.5l3.5 3V3L5 6zM11 5.5a3.5 3.5 0 0 1 0 5M12.8 3.5a6.3 6.3 0 0 1 0 9" />
  </Svg>
);
export const IconMute = () => (
  <Svg>
    <path d="M2.5 6v4h2.5l3.5 3V3L5 6zM11 6l3.5 4M14.5 6 11 10" />
  </Svg>
);
export const IconZoomIn = () => (
  <Svg>
    <circle cx="7" cy="7" r="4.5" />
    <path d="m10.5 10.5 3.5 3.5M5 7h4M7 5v4" />
  </Svg>
);
export const IconZoomOut = () => (
  <Svg>
    <circle cx="7" cy="7" r="4.5" />
    <path d="m10.5 10.5 3.5 3.5M5 7h4" />
  </Svg>
);
export const IconExport = () => (
  <Svg>
    <path d="M8 10V2M4.8 5.2 8 2l3.2 3.2M2.5 9v4.5h11V9" />
  </Svg>
);
export const IconClose = () => (
  <Svg>
    <path d="m3.5 3.5 9 9M12.5 3.5l-9 9" />
  </Svg>
);
export const IconDuplicate = () => (
  <Svg>
    <rect x="5" y="5" width="8.5" height="8.5" rx="1.5" />
    <path d="M11 5V3.5A1 1 0 0 0 10 2.5H3.5a1 1 0 0 0-1 1V10a1 1 0 0 0 1 1H5" />
  </Svg>
);
export const IconFolder = () => (
  <Svg>
    <path d="M1.5 4.5a1 1 0 0 1 1-1h3.3l1.5 1.5h6.2a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" />
  </Svg>
);
export const IconSave = () => (
  <Svg>
    <path d="M2.5 3.5a1 1 0 0 1 1-1h7.3l2.7 2.7v7.3a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z" />
    <path d="M5 2.5v3h5v-3M4.8 13.5v-4h6.4v4" />
  </Svg>
);
export const IconFile = () => (
  <Svg>
    <path d="M3.5 1.8h5.5l3.5 3.5v8.9H3.5z M9 1.8v3.5h3.5" />
  </Svg>
);
export const IconImage = () => (
  <Svg>
    <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
    <circle cx="5.7" cy="6" r="1.2" />
    <path d="m2.5 12 3.8-3.8 2.7 2.7 2-2 2.5 2.5" />
  </Svg>
);
export const IconFullscreen = () => (
  <Svg>
    <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />
  </Svg>
);
export const IconBack = () => (
  <Svg>
    <path d="M10 3 5 8l5 5" />
  </Svg>
);
export const IconCheck = () => (
  <Svg>
    <path d="m3 8.5 3 3 7-7" />
  </Svg>
);

/** The app icon in miniature: clips cut by the notched playhead. */
/** Bracket + bar: the part before the playhead goes away. */
export const IconTrimStart = () => (
  <Svg>
    <path d="M10 2v12M3 4h4v8H3" />
    <path d="M13 6.5 11.5 8l1.5 1.5" />
  </Svg>
);
export const IconTrimEnd = () => (
  <Svg>
    <path d="M6 2v12M13 4H9v8h4" />
    <path d="M3 6.5 4.5 8 3 9.5" />
  </Svg>
);
export const IconCopy = () => (
  <Svg>
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
    <path d="M10.5 3.5V3a.5.5 0 0 0-.5-.5H3a.5.5 0 0 0-.5.5v7a.5.5 0 0 0 .5.5h.5" />
  </Svg>
);
export const IconPaste = () => (
  <Svg>
    <path d="M5.5 3H4a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V4a1 1 0 0 0-1-1h-1.5" />
    <rect x="5.5" y="1.8" width="5" height="2.6" rx="0.8" />
  </Svg>
);
/** Film strip above, wave below, pulled apart. */
export const IconDetach = () => (
  <Svg>
    <rect x="2" y="2" width="12" height="5" rx="1" />
    <path d="M2 12h1.5l1-2 1.5 4 1.5-5 1.5 4 1-1H14" />
  </Svg>
);
/** Three overlapping lenses: colour filters stacked on the picture. */
export const IconCaptions = () => (
  <Svg>
    <rect x="1.8" y="3.2" width="12.4" height="9.6" rx="2" />
    <path d="M7 6.6a1.7 1.7 0 1 0 0 2.8M11.6 6.6a1.7 1.7 0 1 0 0 2.8" />
  </Svg>
);
export const IconTransition = () => (
  <Svg>
    <rect x="1.8" y="3.6" width="6.2" height="8.8" rx="1.4" />
    <rect x="8" y="3.6" width="6.2" height="8.8" rx="1.4" />
    <path d="M6.4 8h3.2M8.6 6.8 9.8 8l-1.2 1.2" />
  </Svg>
);
export const IconKey = ({ filled }: { filled?: boolean }) => (
  <Svg>
    <path d="M8 2.6 13.4 8 8 13.4 2.6 8Z" fill={filled ? "currentColor" : "none"} />
  </Svg>
);
export const IconFilter = () => (
  <Svg>
    <circle cx="6" cy="6.2" r="3.6" />
    <circle cx="10" cy="6.2" r="3.6" />
    <circle cx="8" cy="9.8" r="3.6" />
  </Svg>
);
export const IconRotate = () => (
  <Svg>
    <path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v2.8h-2.8" />
  </Svg>
);
export const IconSettings = () => (
  <Svg>
    <path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" />
    <circle cx="10" cy="4.5" r="1.5" />
    <circle cx="6" cy="11.5" r="1.5" />
  </Svg>
);

export const IconHelp = () => (
  <Svg>
    <circle cx="8" cy="8" r="6.2" />
    <path d="M6.2 6.3a1.9 1.9 0 1 1 2.6 1.75c-.5.2-.8.6-.8 1.1v.4" />
    <circle cx="8" cy="11.6" r=".4" fill="currentColor" />
  </Svg>
);
export const BrandMark = () => (
  <svg width="22" height="22" viewBox="0 0 1024 1024" aria-hidden="true" focusable="false">
    <rect x="32" y="32" width="960" height="960" rx="216" fill="#202024" />
    <rect x="168" y="330" width="688" height="104" rx="26" fill="#ececef" />
    <rect x="168" y="472" width="560" height="104" rx="26" fill="#62626e" />
    <rect x="168" y="614" width="688" height="104" rx="26" fill="#3b3b44" />
    <rect x="551" y="300" width="90" height="460" fill="#202024" />
    <path d="M526 196h140v96l-70 54-70-54z" fill="#ff6b3d" />
    <rect x="577" y="310" width="38" height="450" rx="19" fill="#ff6b3d" />
  </svg>
);
