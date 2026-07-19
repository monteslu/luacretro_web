// gfx/ — the shared pixel/sprite editor.
//
// The editor core is parameterized by a SurfaceDescriptor (cell size, color
// budget, guide grids). Format codecs stay per-IDE behind the import/export
// hooks, because every console persists its sheet differently.

export { PixelEditor, default as default } from "./PixelEditor.jsx";
export { normalizeSurface, defaultGrids, cellAt, drawGuides, cellColors, checkCellBudget } from "./surface.js";
export * from "./paint.js";
