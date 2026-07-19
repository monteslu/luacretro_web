// surface.js — the SurfaceDescriptor: everything the shared pixel editor needs
// to know about one console's sprite surface.
//
// The three IDEs' sprite editors were the same program with different console
// facts baked in: how big a spr(n) cell is, which guide grid to emphasize, how
// many colors the bit depth allows. Those facts become this descriptor.
//
// Pixel STORAGE is uniform (a {width,height,px} model with 0xAABBGGRR pixels,
// 0 = transparent). Pixel FORMATS on disk are not (PNG vs .gtg vs CHR), so
// codecs stay per-IDE behind the load/save hooks the editor takes as props.

/**
 * @typedef {object} SurfaceDescriptor
 * @property {number} cellW      spr(n) cell width in pixels
 * @property {number} cellH      spr(n) cell height in pixels
 * @property {number} maxColors  opaque colors the bit depth allows
 * @property {number} [sheetW]   default sheet width for a new blank sheet
 * @property {number} [sheetH]
 * @property {Array<GridSpec>} [grids]  guide overlays, drawn in order (last on
 *   top). Default: a faint 2-cell reference under a prominent cell grid.
 * @property {number[]} [palette]  a FIXED hardware palette (0xAABBGGRR). When
 *   set, the editor picks from it instead of offering a free color picker.
 * @property {number} [fatPixel]  horizontal pixel doubling for consoles whose
 *   pixels are not square (1 = square, the default)
 * @property {string} [cellLabel] how to describe a cell in the readout,
 *   e.g. "8×8 cells"
 *
 * @typedef {object} GridSpec
 * @property {number} step     spacing in pixels
 * @property {string} color    stroke style
 */

/** The default guide grids for a descriptor: a faint 2-cell hint, then cells. */
export function defaultGrids({ cellW, cellH }) {
  return [
    { step: cellW * 2, stepY: cellH * 2, color: "rgba(120,200,255,0.18)" },
    { step: cellW, stepY: cellH, color: "rgba(255,255,255,0.16)" },
  ];
}

/**
 * Fill in a descriptor's derivable fields.
 * @param {SurfaceDescriptor} d
 * @returns {Required<SurfaceDescriptor>}
 */
export function normalizeSurface(d) {
  const cellW = d.cellW ?? 8;
  const cellH = d.cellH ?? cellW;
  return {
    cellW,
    cellH,
    maxColors: d.maxColors ?? 15,
    sheetW: d.sheetW ?? 128,
    sheetH: d.sheetH ?? 128,
    grids: d.grids ?? defaultGrids({ cellW, cellH }),
    palette: d.palette ?? null,
    fatPixel: d.fatPixel ?? 1,
    cellLabel: d.cellLabel ?? `${cellW}×${cellH} cells`,
  };
}

/**
 * The spr(n) index for a pixel: cells are numbered left-to-right,
 * top-to-bottom across the sheet.
 */
export function cellAt(surface, img, x, y) {
  const cols = Math.max(1, Math.floor(img.width / surface.cellW));
  return Math.floor(y / surface.cellH) * cols + Math.floor(x / surface.cellW);
}

/** Draw the descriptor's guide overlays. */
export function drawGuides(ctx, img, zoom, surface, show) {
  const w = img.width * zoom, h = img.height * zoom;
  ctx.clearRect(0, 0, w, h);
  if (!show) return;
  ctx.lineWidth = 1;
  for (const g of surface.grids) {
    const stepX = g.step, stepY = g.stepY ?? g.step;
    if (!stepX || !stepY) continue;
    ctx.strokeStyle = g.color;
    ctx.beginPath();
    for (let x = stepX; x < img.width; x += stepX) {
      const p = x * zoom + 0.5;
      ctx.moveTo(p, 0); ctx.lineTo(p, h);
    }
    for (let y = stepY; y < img.height; y += stepY) {
      const p = y * zoom + 0.5;
      ctx.moveTo(0, p); ctx.lineTo(w, p);
    }
    ctx.stroke();
  }
}
