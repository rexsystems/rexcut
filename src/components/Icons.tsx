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

/* Timeline tools and track controls. */
export const IconPointer = () => (
  <Svg>
    <path d="M3.5 2.5 12 8.2l-3.9.8 2.3 4.3-1.6.8-2.3-4.3L3.5 12.5z" />
  </Svg>
);
export const IconRazor = () => (
  <Svg>
    <path d="M10.5 1.5 4 8l1.6 1.6M11.5 5.5 5.6 9.6M5.6 9.6 3 14.5M5.6 9.6l2.8 2.8" />
    <circle cx="10.8" cy="11.8" r="2" />
  </Svg>
);
export const IconRipple = () => (
  <Svg>
    <path d="M2 4h5v8H2M9 4h5v8H9M7 8h2M11 6.5 12.5 8 11 9.5" />
  </Svg>
);
export const IconRoll = () => (
  <Svg>
    <path d="M1.5 4h5.5v8H1.5M14.5 4H9v8h5.5M8 2v12M5 8H3M11 8h2" />
  </Svg>
);
export const IconSlip = () => (
  <Svg>
    <path d="M4 3.5h8v9H4zM2.5 8h11M5 6.5 3.5 8 5 9.5M11 6.5 12.5 8 11 9.5" />
  </Svg>
);
export const IconSlide = () => (
  <Svg>
    <path d="M1.5 5h3v6h-3M14.5 5h-3v6h3M6 3.5h4v9H6M7 8h2" />
  </Svg>
);
export const IconMagnet = () => (
  <Svg>
    <path d="M3.5 2.5v5a4.5 4.5 0 0 0 9 0v-5h-3v5a1.5 1.5 0 0 1-3 0v-5zM3.5 5h3M9.5 5h3" />
  </Svg>
);
export const IconLink = () => (
  <Svg>
    <path d="M6.8 9.2a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2l-.9.9M9.2 6.8a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l.9-.9" />
  </Svg>
);
export const IconUnlink = () => (
  <Svg>
    <path d="M9.5 4.2l.8-.8a2.6 2.6 0 0 1 3.7 3.7l-.8.8M6.5 11.8l-.8.8a2.6 2.6 0 0 1-3.7-3.7l.8-.8M2 2l12 12" />
  </Svg>
);
export const IconLock = () => (
  <Svg>
    <rect x="3.5" y="7" width="9" height="6.5" rx="1.2" />
    <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
  </Svg>
);
export const IconUnlock = () => (
  <Svg>
    <rect x="3.5" y="7" width="9" height="6.5" rx="1.2" />
    <path d="M5.5 7V5a2.5 2.5 0 0 1 4.8-1" />
  </Svg>
);
export const IconMarker = () => (
  <Svg>
    <path d="M4 2.5h8v7.5L8 13.5 4 10z" />
  </Svg>
);
export const IconHeadphones = () => (
  <Svg>
    <path d="M2.5 10V8a5.5 5.5 0 0 1 11 0v2M2.5 10h2.5v3.5H2.5zM11 10h2.5v3.5H11z" />
  </Svg>
);
export const IconGrip = () => (
  <Svg>
    <path d="M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01" strokeWidth="2.2" />
  </Svg>
);
export const IconLoop = () => (
  <Svg>
    <path d="M2.5 7.5V7a3 3 0 0 1 3-3H12M10 2l2 2-2 2M13.5 8.5V9a3 3 0 0 1-3 3H4M6 14l-2-2 2-2" />
  </Svg>
);
export const IconRange = () => (
  <Svg>
    <path d="M3 3v10M13 3v10M3 8h10M5.5 6 3 8l2.5 2M10.5 6 13 8l-2.5 2" />
  </Svg>
);
export const IconGap = () => (
  <Svg>
    <path d="M1.5 4h4v8h-4M14.5 4h-4v8h4M7 8h2M6.5 6 8 8 6.5 10M9.5 6 8 8l1.5 2" />
  </Svg>
);
export const IconSpeed = () => (
  <Svg>
    <path d="M2.5 11a5.5 5.5 0 1 1 11 0M8 11l2.8-3.3M8 11h.01" />
  </Svg>
);
export const IconFit = () => (
  <Svg>
    <path d="M2 5V2.5h3M14 5V2.5h-3M2 11v2.5h3M14 11v2.5h-3M5 8h6M6.5 6.5 5 8l1.5 1.5M9.5 6.5 11 8l-1.5 1.5" />
  </Svg>
);
export const IconOverwrite = () => (
  <Svg>
    <path d="M2 5h12v6H2zM6 3v10" />
    <path d="M2 5l4 6M6 5l-4 6" strokeWidth="1" />
  </Svg>
);
export const IconChevronDown = () => (
  <Svg>
    <path d="M4 6l4 4 4-4" />
  </Svg>
);

export const IconChevronUp = () => (
  <Svg>
    <path d="M4 10l4-4 4 4" />
  </Svg>
);

export const IconCrop = () => (
  <Svg>
    <path d="M4.5 1.5v10h10M1.5 4.5h10v10" />
  </Svg>
);
export const IconPicker = () => (
  <Svg>
    <path d="m9 4 3 3M10.2 5.8 4.5 11.5 2.5 13.5l2-2zM10 3l1.2-1.2a1.4 1.4 0 0 1 2 0l1 1a1.4 1.4 0 0 1 0 2L13 6z" />
  </Svg>
);
export const IconReverse = () => (
  <Svg>
    <path d="M8 3.5v9L1.5 8zM14.5 3.5v9L8 8z" />
  </Svg>
);
export const IconSnow = () => (
  <Svg>
    <path d="M8 1.5v13M2.4 4.8l11.2 6.4M13.6 4.8 2.4 11.2M6.5 2.5 8 4l1.5-1.5M6.5 13.5 8 12l1.5 1.5" />
  </Svg>
);
export const IconMic = () => (
  <Svg>
    <path d="M5.8 4a2.2 2.2 0 0 1 4.4 0v3.8a2.2 2.2 0 0 1-4.4 0zM3.2 7.5a4.8 4.8 0 0 0 9.6 0M8 12.3v2.2" />
  </Svg>
);
export const IconStop = () => (
  <Svg>
    <path d="M4 4h8v8H4z" fill="currentColor" stroke="none" />
  </Svg>
);
export const IconElements = () => (
  <Svg>
    <path d="M2 9h5v5H2zM8 1.8 11.4 7H4.6z" />
    <circle cx="11.6" cy="11.5" r="2.6" />
  </Svg>
);
export const IconDuck = () => (
  <Svg>
    <path d="M1.5 5.5h3.2c1.8 0 1.6 5 3.3 5s1.5-5 3.3-5h3.2" />
    <path d="M8 2v4.5M6.3 5 8 6.6 9.7 5" />
  </Svg>
);
export const IconHistory = () => (
  <Svg>
    <path d="M2.2 8a5.8 5.8 0 1 0 1.9-4.3L2 5.6M2 2.2v3.4h3.4M8 5v3.3l2.3 1.4" />
  </Svg>
);
