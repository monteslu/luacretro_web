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
 * @property {ColorRules} [colorRules]  a PER-CELL color budget. `maxColors` is
 *   a whole-sheet limit, which is the right model for a console with one shared
 *   palette — but the 8-bit tile machines constrain colors per CELL instead
 *   (the NES: 3 + transparent from one sub-palette per 8x8 tile; the C64: a
 *   shared backdrop + 3 free per 4x8 cell). That is "attribute clash", and art
 *   that ignores it looks right in the editor and wrong on hardware. When set,
 *   the editor checks the budget for the cell being painted rather than the
 *   sheet as a whole.
 *
 * @typedef {object} ColorRules
 * @property {number} maxPerCell    opaque colors allowed within one cell
 * @property {boolean} [transparent] whether transparent is free (not counted)
 * @property {number} [shared]      colors that are global rather than per-cell
 *   (the C64's shared backdrop), so they never consume a cell's budget. The
 *   editor treats the first `shared` colors of the sheet's palette as free.
 * @property {string} [note]        one line shown in the editor readout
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
    colorRules: d.colorRules ?? null,
  };
}

/**
 * The distinct opaque colors already used inside one cell.
 *
 * @param {object} surface  a normalized descriptor
 * @param {{width:number,height:number,px:Uint32Array}} img
 * @param {number} x  any pixel in the cell
 * @param {number} y
 * @returns {Set<number>}
 */
export function cellColors(surface, img, x, y) {
  const cx = Math.floor(x / surface.cellW) * surface.cellW;
  const cy = Math.floor(y / surface.cellH) * surface.cellH;
  const seen = new Set();
  for (let yy = cy; yy < Math.min(cy + surface.cellH, img.height); yy++) {
    for (let xx = cx; xx < Math.min(cx + surface.cellW, img.width); xx++) {
      const c = img.px[yy * img.width + xx];
      if (c !== 0 && (c >>> 24) !== 0) seen.add(c);
    }
  }
  return seen;
}

/**
 * Would painting `color` at (x,y) exceed this cell's color budget?
 *
 * Returns null when the paint is allowed, or a human-readable reason when it is
 * not. Only meaningful for descriptors that declare colorRules; callers should
 * skip the check otherwise.
 *
 * The check is deliberately about the RESULT, not the stroke: a color already
 * present in the cell is always free, and so is transparent when the rules say
 * so. That means erasing and recoloring within budget never trip it.
 */
export function checkCellBudget(surface, img, x, y, color, sharedColors = []) {
  const rules = surface.colorRules;
  if (!rules) return null;
  if (color === 0 && rules.transparent !== false) return null;   // erasing is free
  if (sharedColors.includes(color)) return null;                 // a global color
  const used = cellColors(surface, img, x, y);
  for (const s of sharedColors) used.delete(s);
  if (used.has(color)) return null;                              // already in the cell
  if (used.size < rules.maxPerCell) return null;
  const cell = `${Math.floor(x / surface.cellW)},${Math.floor(y / surface.cellH)}`;
  return `cell ${cell} already uses ${rules.maxPerCell} color${rules.maxPerCell === 1 ? "" : "s"}`
    + `${rules.transparent === false ? "" : " + transparent"} — reuse one of them`;
}

/**
 * The spr(n) index for a pixel: cells are numbered left-to-right,
 * top-to-bottom across the sheet.
 */
export function cellAt(surface, img, x, y) {
  const cols = Math.max(1, Math.floor(img.width / surface.cellW));
  return Math.floor(y / surface.cellH) * cols + Math.floor(x / surface.cellW);
}

/**
 * Draw the descriptor's guide overlays.
 *
 * `zoomX` is the HORIZONTAL zoom, which differs from `zoom` on consoles with
 * non-square pixels (fatPixel > 1). It defaults to `zoom`, so callers that
 * predate fat pixels keep their square behaviour unchanged.
 */
export function drawGuides(ctx, img, zoom, surface, show, zoomX = zoom) {
  const w = img.width * zoomX, h = img.height * zoom;
  ctx.clearRect(0, 0, w, h);
  if (!show) return;
  ctx.lineWidth = 1;
  for (const g of surface.grids) {
    const stepX = g.step, stepY = g.stepY ?? g.step;
    if (!stepX || !stepY) continue;
    ctx.strokeStyle = g.color;
    ctx.beginPath();
    for (let x = stepX; x < img.width; x += stepX) {
      const p = x * zoomX + 0.5;
      ctx.moveTo(p, 0); ctx.lineTo(p, h);
    }
    for (let y = stepY; y < img.height; y += stepY) {
      const p = y * zoom + 0.5;
      ctx.moveTo(0, p); ctx.lineTo(w, p);
    }
    ctx.stroke();
  }
}
