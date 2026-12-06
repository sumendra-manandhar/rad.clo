// Crop and background removal for customers' uploaded artwork, done in the
// browser on a canvas. The result is the exact PNG that gets printed, so the
// 3D preview and the print always match.

/** Part of the original image to keep, as fractions (0–1) of its width/height */
export type Crop = { x: number; y: number; w: number; h: number };

/**
 * keep  = leave the background as it is
 * edges = remove the background colour where it touches the image border
 *         (white inside the artwork, like eyes or letter holes, stays)
 * all   = remove that colour everywhere in the image
 */
export type BgMode = "keep" | "edges" | "all";

export type ArtEdit = {
  crop: Crop;
  bg: BgMode;
  /** Background colour to remove, [r, g, b] */
  color: [number, number, number];
  /** How different a pixel can be from the colour and still count as background (0–100) */
  tolerance: number;
  /** Extra band past the tolerance that fades out, for smooth edges (0–40) */
  soften: number;
};

export const FULL_CROP: Crop = { x: 0, y: 0, w: 1, h: 1 };

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("That image couldn't be loaded."));
    img.src = src;
  });
}

/** The image drawn at most `max` px on its long side */
function sample(img: HTMLImageElement, max: number) {
  const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * s));
  const h = Math.max(1, Math.round(img.naturalHeight * s));
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  ctx.canvas.width = w;
  ctx.canvas.height = h;
  ctx.drawImage(img, 0, 0, w, h);
  return { data: ctx.getImageData(0, 0, w, h).data, w, h };
}

/**
 * Looks at the image's border to suggest settings: the most common border
 * colour, whether the image is already transparent, and whether the border
 * is one solid colour (a logo or illustration) or busy (a photo).
 */
export function analyse(img: HTMLImageElement): {
  color: [number, number, number];
  transparent: boolean;
  solid: boolean;
} {
  const { data, w, h } = sample(img, 400);
  const border: number[] = [];
  for (let x = 0; x < w; x++) border.push(x, (h - 1) * w + x);
  for (let y = 1; y < h - 1; y++) border.push(y * w, y * w + w - 1);

  let clear = 0;
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  for (const p of border) {
    const i = p * 4;
    if (data[i + 3] < 128) {
      clear++;
      continue;
    }
    const key = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
    const bk = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    bk.n++;
    bk.r += data[i];
    bk.g += data[i + 1];
    bk.b += data[i + 2];
    buckets.set(key, bk);
  }
  let best = { n: 0, r: 255, g: 255, b: 255 };
  for (const bk of buckets.values()) if (bk.n > best.n) best = bk;
  const color: [number, number, number] = best.n
    ? [Math.round(best.r / best.n), Math.round(best.g / best.n), Math.round(best.b / best.n)]
    : [255, 255, 255];

  // How much of the opaque border is close to that colour
  let near = 0;
  const opaque = border.length - clear;
  for (const p of border) {
    const i = p * 4;
    if (data[i + 3] >= 128 && distance(data, i, color) <= 12) near++;
  }
  return { color, transparent: clear / border.length > 0.3, solid: opaque > 0 && near / opaque > 0.6 };
}

/** Colour distance on a 0–100 scale */
function distance(px: Uint8ClampedArray, i: number, c: [number, number, number]) {
  const dr = px[i] - c[0];
  const dg = px[i + 1] - c[1];
  const db = px[i + 2] - c[2];
  return (Math.sqrt(dr * dr + dg * dg + db * db) / 441.673) * 100;
}

/** Suggested starting settings for a freshly uploaded image */
export function defaultEdit(img: HTMLImageElement): ArtEdit {
  const a = analyse(img);
  return {
    crop: { ...FULL_CROP },
    // Already-transparent PNGs and photos start untouched; solid backgrounds start removed.
    bg: a.transparent || !a.solid ? "keep" : "edges",
    color: a.color,
    tolerance: 14,
    soften: 10,
  };
}

/**
 * Draws the edited artwork: cropped, at most `max` px on its long side, with
 * the background removed. `crop` can be overridden (the editor previews the
 * whole image and shows the crop as an overlay).
 */
export function renderEdit(img: HTMLImageElement, edit: ArtEdit, max: number, crop: Crop = edit.crop): HTMLCanvasElement {
  const sx = crop.x * img.naturalWidth;
  const sy = crop.y * img.naturalHeight;
  const sw = Math.max(1, crop.w * img.naturalWidth);
  const sh = Math.max(1, crop.h * img.naturalHeight);
  const s = Math.min(1, max / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * s));
  const h = Math.max(1, Math.round(sh * s));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
  if (edit.bg === "keep") return canvas;

  const image = ctx.getImageData(0, 0, w, h);
  const px = image.data;
  const tol = edit.tolerance;
  const soft = Math.max(0.0001, edit.soften);
  const reach = tol + edit.soften;
  // Opacity kept for a pixel at distance d from the background colour
  const keep = (d: number) => (d <= tol ? 0 : d >= reach ? 1 : (d - tol) / soft);

  if (edit.bg === "all") {
    for (let i = 0; i < px.length; i += 4) {
      const k = keep(distance(px, i, edit.color));
      if (k < 1) px[i + 3] = Math.round(px[i + 3] * k);
    }
  } else {
    // Flood fill inwards from the border through background-coloured (or
    // already transparent) pixels.
    const seen = new Uint8Array(w * h);
    const stack = new Int32Array(w * h);
    let top = 0;
    const passable = (p: number) => px[p * 4 + 3] < 16 || distance(px, p * 4, edit.color) < reach;
    const push = (p: number) => {
      if (!seen[p] && passable(p)) {
        seen[p] = 1;
        stack[top++] = p;
      }
    };
    for (let x = 0; x < w; x++) {
      push(x);
      push((h - 1) * w + x);
    }
    for (let y = 0; y < h; y++) {
      push(y * w);
      push(y * w + w - 1);
    }
    while (top) {
      const p = stack[--top];
      const i = p * 4;
      px[i + 3] = Math.round(px[i + 3] * keep(distance(px, i, edit.color)));
      const x = p % w;
      if (x > 0) push(p - 1);
      if (x < w - 1) push(p + 1);
      if (p >= w) push(p - w);
      if (p < w * (h - 1)) push(p + w);
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

/** Bounds of the visible (non-transparent) pixels, as fractions of the canvas; null if it's empty */
export function visibleBounds(canvas: HTMLCanvasElement): Crop | null {
  const { width: w, height: h } = canvas;
  const px = canvas.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, w, h).data;
  let x0 = w,
    y0 = h,
    x1 = -1,
    y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (px[(y * w + x) * 4 + 3] > 12) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  return { x: x0 / w, y: y0 / h, w: (x1 - x0 + 1) / w, h: (y1 - y0 + 1) / h };
}

/** The colour at a point (fractions of the image) */
export function colorAt(img: HTMLImageElement, fx: number, fy: number): [number, number, number] {
  const { data, w, h } = sample(img, 600);
  const x = Math.min(w - 1, Math.max(0, Math.floor(fx * w)));
  const y = Math.min(h - 1, Math.max(0, Math.floor(fy * h)));
  const i = (y * w + x) * 4;
  return [data[i], data[i + 1], data[i + 2]];
}

export const toHex = ([r, g, b]: [number, number, number]) =>
  `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
