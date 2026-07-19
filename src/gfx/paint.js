// paint.js — the raster operations behind the pixel editor's tools.
//
// Pure functions over a {width, height, px} sheet model. No React, no console
// specifics: every IDE's editor ran identical copies of these.

/** Transparent pixel. */
export const TRANSPARENT = 0;

export const getPixel = (img, x, y) => (
  x < 0 || y < 0 || x >= img.width || y >= img.height ? 0 : img.px[y * img.width + x]
);

export function setPixel(img, x, y, c) {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  img.px[y * img.width + x] = c >>> 0;
}

export const cloneSheet = (img) => ({ ...img, px: Uint32Array.from(img.px) });

/** 0xAABBGGRR -> [r, g, b]. */
export const colorParts = (c) => [c & 0xff, (c >> 8) & 0xff, (c >> 16) & 0xff];

/** 0xAABBGGRR -> "#rrggbb". */
export const colorHex = (c) => {
  const [r, g, b] = colorParts(c);
  return "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
};

/** "#rrggbb" -> 0xAABBGGRR (opaque). */
export const hexColor = (hex) => {
  const v = parseInt(hex.slice(1), 16);
  const r = (v >> 16) & 0xff, g = (v >> 8) & 0xff, b = v & 0xff;
  return ((0xff << 24) | (b << 16) | (g << 8) | r) >>> 0;
};

/** The distinct opaque colors used by a sheet, in first-seen order. */
export function paletteOf(img) {
  const seen = new Set();
  const out = [];
  for (const c of img.px) {
    if (!c || seen.has(c)) continue;
    seen.add(c);
    out.push(c);
  }
  return out;
}

/** Flood the same-color region at (x,y); `bounds` fences it (a selection). */
export function floodFill(img, x, y, target, replace, bounds) {
  if (target === replace) return;
  const b = bounds ?? { x0: 0, y0: 0, x1: img.width - 1, y1: img.height - 1 };
  const stack = [[x, y]];
  while (stack.length) {
    const [cx, cy] = stack.pop();
    if (cx < b.x0 || cy < b.y0 || cx > b.x1 || cy > b.y1) continue;
    if (getPixel(img, cx, cy) !== target) continue;
    setPixel(img, cx, cy, replace);
    stack.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]);
  }
}

/** Bresenham line. */
export function drawLine(img, x0, y0, x1, y1, c) {
  const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  for (;;) {
    setPixel(img, x0, y0, c);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) { err -= dy; x0 += sx; }
    if (e2 < dx) { err += dx; y0 += sy; }
  }
}

/** Rectangle outline, corners included. */
export function drawRect(img, x0, y0, x1, y1, c) {
  const lx = Math.min(x0, x1), hx = Math.max(x0, x1);
  const ly = Math.min(y0, y1), hy = Math.max(y0, y1);
  for (let x = lx; x <= hx; x++) { setPixel(img, x, ly, c); setPixel(img, x, hy, c); }
  for (let y = ly; y <= hy; y++) { setPixel(img, lx, y, c); setPixel(img, hx, y, c); }
}

/** Paint a sheet into an ImageData; transparent reads as a checkerboard. */
export function drawSheetInto(ctx, img) {
  const id = ctx.createImageData(img.width, img.height);
  const d = id.data;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const c = img.px[y * img.width + x];
      const o = (y * img.width + x) * 4;
      if (!c) {
        const v = ((x >> 2) + (y >> 2)) & 1 ? 44 : 32;
        d[o] = v; d[o + 1] = v; d[o + 2] = v + 4; d[o + 3] = 255;
      } else {
        const [r, g, b] = colorParts(c);
        d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = 255;
      }
    }
  }
  ctx.putImageData(id, 0, 0);
}

/** Copy a selection rect out of a sheet. */
export function copyRegion(img, sel) {
  const w = sel.x1 - sel.x0 + 1, h = sel.y1 - sel.y0 + 1;
  const data = new Uint32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      data[y * w + x] = getPixel(img, sel.x0 + x, sel.y0 + y);
    }
  }
  return { w, h, data };
}

/** An RGBA canvas of a clipboard region, for the drag ghost. */
export function regionCanvas(clip) {
  const c = document.createElement("canvas");
  c.width = clip.w; c.height = clip.h;
  const ctx = c.getContext("2d");
  const id = ctx.createImageData(clip.w, clip.h);
  for (let i = 0; i < clip.w * clip.h; i++) {
    const o = i * 4;
    if (!clip.data[i]) { id.data[o + 3] = 0; continue; }
    const [r, g, b] = colorParts(clip.data[i]);
    id.data[o] = r; id.data[o + 1] = g; id.data[o + 2] = b; id.data[o + 3] = 255;
  }
  ctx.putImageData(id, 0, 0);
  return c;
}

/** Stamp a clipboard region at `at`, keeping its holes. */
export function stampRegion(img, clip, at) {
  for (let y = 0; y < clip.h; y++) {
    const sy = at.y + y;
    if (sy < 0 || sy >= img.height) continue;
    for (let x = 0; x < clip.w; x++) {
      const sx = at.x + x;
      if (sx < 0 || sx >= img.width) continue;
      const c = clip.data[y * clip.w + x];
      if (c) setPixel(img, sx, sy, c);
    }
  }
}
