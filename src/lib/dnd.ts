/** The library item being dragged right now, so the timeline can show where it would land while it is still in the air. */
let dragging: string | null = null;

export const setMediaDrag = (id: string | null) => {
  dragging = id;
};

export const mediaDrag = () => dragging;

export const MEDIA_MIME = "application/x-rexcut-media";
