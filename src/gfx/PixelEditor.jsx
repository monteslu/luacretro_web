// PixelEditor.jsx — the shared sprite-sheet editor.
//
// gba's and md's SpriteEditors were 442 and 445 lines differing by ~29 COSMETIC
// lines (cell size and which guide grid is emphasized). That difference is now
// the SurfaceDescriptor; this is the rest, once.
//
// What stays per-IDE: the FORMAT codecs. Every console persists its sheet
// differently (PNG for gba/md, .gtg for gametank, CHR elsewhere), so import and
// export arrive as the `onImport`/`onExport` hooks rather than being inlined.

import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import {
  TRANSPARENT, getPixel, setPixel, cloneSheet, paletteOf,
  colorHex, hexColor, floodFill, drawLine, drawRect,
  drawSheetInto, copyRegion, regionCanvas, stampRegion,
} from "./paint.js";
import { normalizeSurface, cellAt, drawGuides, checkCellBudget } from "./surface.js";

// drawing tools: id -> label + tooltip
const TOOLS = [
  { id: "pencil", label: "✏", tip: "Pencil" },
  { id: "eraser", label: "◻", tip: "Eraser (paint transparent)" },
  { id: "fill", label: "🪣", tip: "Fill (flood the same-color region; a selection fences it)" },
  { id: "line", label: "╱", tip: "Line" },
  { id: "rect", label: "▭", tip: "Rectangle (outline)" },
  { id: "dropper", label: "💧", tip: "Eyedropper (pick a color from the sheet)" },
  { id: "select", label: "⬚", tip: "Select (drag a box; Ctrl+C copy, Ctrl+X cut, Ctrl+V paste, Del clears)" },
];

/** stable default: a literal [] would be a new array identity each render */
const EMPTY_SHARED = [];

/**
 * @param {object} props
 * @param {{width:number,height:number,px:Uint32Array}|null} props.sheet
 * @param {(sheet: object) => void} props.onChange  fires with a NEW model per
 *   edit (immutable so React and autosave see it)
 * @param {object} props.surface       SurfaceDescriptor for this console
 * @param {() => void} [props.onImport]  format-specific import (a hook: the
 *   codec is per-IDE)
 * @param {() => void} [props.onExport]
 * @param {string} [props.importLabel]
 * @param {string} [props.exportLabel]
 * @param {string} [props.message]     transient status from the host IDE
 * @param {() => void} [props.onNew]   create a blank sheet when there is none
 * @param {React.ReactNode} [props.extraTools]  IDE-specific toolbar items
 * @param {number[]} [props.sharedColors]  colors that are GLOBAL rather than
 *   per-cell (the C64's shared backdrop), so they never consume a cell's
 *   color budget. Only meaningful with surface.colorRules.
 */
export function PixelEditor({
  sheet, onChange, surface: rawSurface,
  onImport, onExport, importLabel = "import", exportLabel = "export .png",
  message, onNew, extraTools, sharedColors = EMPTY_SHARED,
}) {
  const surface = useMemo(() => normalizeSurface(rawSurface || {}), [rawSurface]);
  // Horizontal zoom is SEPARATE from vertical: consoles with non-square pixels
  // (fatPixel > 1, e.g. the C64's 2:1 multicolor mode) must be drawn wide or the
  // artist is composing at a shape the hardware will never show. Every
  // screen-space x — canvas width, overlay, hit-testing, selection, paste ghost
  // — goes through zoomX; every y through zoom.
  const canvasRef = useRef(null);
  const overlayRef = useRef(null);
  const rootRef = useRef(null);
  const [zoom, setZoom] = useState(4);
  const zoomX = zoom * surface.fatPixel;
  const [tool, setTool] = useState("pencil");
  const [color, setColor] = useState(0xffffffff >>> 0);
  const [showGrid, setShowGrid] = useState(true);
  const [hover, setHover] = useState(null);
  const [msg, setMsg] = useState("");
  const drawing = useRef(null);

  const [sel, setSel] = useState(null);          // { x0, y0, x1, y1 }
  const [clip, setClip] = useState(null);        // { w, h, data: Uint32Array }
  const [pasting, setPasting] = useState(null);  // { x, y } ghost anchor
  const clipCanvas = useRef(null);

  const palette = useMemo(() => (sheet ? paletteOf(sheet) : []), [sheet]);
  const MAX_COLORS = surface.maxColors;
  const flash = useCallback((m) => { setMsg(m); setTimeout(() => setMsg(""), 4000); }, []);

  // undo/redo: whole-edit snapshots
  const undoStack = useRef([]);
  const redoStack = useRef([]);
  const [histLen, setHistLen] = useState({ u: 0, r: 0 });
  const snapshot = useCallback(() => {
    undoStack.current.push(cloneSheet(sheet));
    if (undoStack.current.length > 40) undoStack.current.shift();
    redoStack.current.length = 0;
    setHistLen({ u: undoStack.current.length, r: 0 });
  }, [sheet]);
  const undo = useCallback(() => {
    if (!undoStack.current.length) return;
    redoStack.current.push(cloneSheet(sheet));
    onChange(undoStack.current.pop());
    setHistLen({ u: undoStack.current.length, r: redoStack.current.length });
  }, [sheet, onChange]);
  const redo = useCallback(() => {
    if (!redoStack.current.length) return;
    undoStack.current.push(cloneSheet(sheet));
    onChange(redoStack.current.pop());
    setHistLen({ u: undoStack.current.length, r: redoStack.current.length });
  }, [sheet, onChange]);

  useEffect(() => {
    const ctx = canvasRef.current?.getContext("2d");
    if (ctx && sheet) drawSheetInto(ctx, sheet);
  }, [sheet]);

  useEffect(() => {
    const ctx = overlayRef.current?.getContext("2d");
    if (!ctx || !sheet) return;
    drawGuides(ctx, sheet, zoom, surface, showGrid, zoomX);
    if (pasting && clipCanvas.current) {
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.globalAlpha = 0.7;
      ctx.drawImage(clipCanvas.current, pasting.x * zoomX, pasting.y * zoom,
        clipCanvas.current.width * zoomX, clipCanvas.current.height * zoom);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = "rgba(120,255,160,0.9)";
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(pasting.x * zoomX + 0.5, pasting.y * zoom + 0.5,
        clipCanvas.current.width * zoomX, clipCanvas.current.height * zoom);
      ctx.restore();
    } else if (sel) {
      ctx.save();
      ctx.strokeStyle = "rgba(255,255,255,0.95)";
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(sel.x0 * zoomX + 0.5, sel.y0 * zoom + 0.5,
        (sel.x1 - sel.x0 + 1) * zoomX, (sel.y1 - sel.y0 + 1) * zoom);
      ctx.restore();
    }
  }, [sheet, zoom, zoomX, showGrid, sel, pasting, surface]);

  const pixelAt = useCallback((e) => {
    const rect = canvasRef.current.getBoundingClientRect();
    const x = Math.floor((e.clientX - rect.left) / zoomX);
    const y = Math.floor((e.clientY - rect.top) / zoom);
    if (!sheet || x < 0 || y < 0 || x >= sheet.width || y >= sheet.height) return null;
    return { x, y };
  }, [zoomX, zoom, sheet]);

  // painting with a NEW color only when there's palette room.
  //
  // Two different budgets, and a console uses one or the other:
  //  - colorRules: a PER-CELL limit (attribute clash). Checked against the cell
  //    under the cursor, so it needs the paint position.
  //  - maxColors: a whole-sheet limit, for consoles with one shared palette.
  const canUse = useCallback((c, at) => {
    if (surface.colorRules) {
      if (!at || !sheet) return true;
      const why = checkCellBudget(surface, sheet, at.x, at.y, c === TRANSPARENT ? 0 : c, sharedColors);
      if (why) { flash(why); return false; }
      return true;
    }
    if (c === TRANSPARENT || palette.includes(c)) return true;
    if (palette.length >= MAX_COLORS) {
      flash(`palette full (${MAX_COLORS} opaque colors max) — reuse an existing color`);
      return false;
    }
    return true;
  }, [palette, MAX_COLORS, flash, surface, sheet, sharedColors]);

  const normSel = (a, b) => ({
    x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y),
    x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y),
  });
  const copySel = useCallback(() => {
    if (!sel || !sheet) return;
    const region = copyRegion(sheet, sel);
    setClip(region);
    clipCanvas.current = regionCanvas(region);
  }, [sel, sheet]);
  const clearSel = useCallback(() => {
    if (!sel || !sheet) return;
    snapshot();
    const img = cloneSheet(sheet);
    for (let y = sel.y0; y <= sel.y1; y++) {
      for (let x = sel.x0; x <= sel.x1; x++) setPixel(img, x, y, TRANSPARENT);
    }
    onChange(img);
  }, [sel, sheet, snapshot, onChange]);
  const cutSel = useCallback(() => { copySel(); clearSel(); }, [copySel, clearSel]);
  const pasteBegin = useCallback(() => {
    if (!clip || !sheet) return;
    setTool("select");
    setSel(null);
    setPasting({
      x: (hover?.x ?? sheet.width / 2) - (clip.w >> 1),
      y: (hover?.y ?? sheet.height / 2) - (clip.h >> 1),
    });
  }, [clip, hover, sheet]);
  const stampPaste = useCallback((at) => {
    if (!clip || !at || !sheet) return;
    // pasting can bring colors in — check the budget across the union
    const incoming = new Set();
    for (const c of clip.data) if (c) incoming.add(c);
    const union = new Set([...palette, ...incoming]);
    if (union.size > MAX_COLORS) {
      flash(`paste needs ${union.size} colors (max ${MAX_COLORS}) — erase or recolor first`);
      setPasting(null);
      return;
    }
    snapshot();
    const img = cloneSheet(sheet);
    stampRegion(img, clip, at);
    onChange(img);
    setPasting(null);
  }, [clip, sheet, palette, snapshot, onChange, MAX_COLORS, flash]);

  const onDown = (e) => {
    const p = pixelAt(e);
    if (!p) return;
    e.preventDefault();
    rootRef.current?.focus();
    if (tool === "dropper") {
      const c = getPixel(sheet, p.x, p.y);
      if (c) setColor(c);
      else setTool("eraser");
      return;
    }
    if (pasting) { stampPaste(pasting); return; }
    if (tool === "select") {
      drawing.current = { tool: "select", start: p };
      setSel({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
      return;
    }
    const paint = tool === "eraser" ? TRANSPARENT : color;
    if (!canUse(paint, p)) return;
    snapshot();
    const img = cloneSheet(sheet);
    if (tool === "pencil" || tool === "eraser") {
      setPixel(img, p.x, p.y, paint);
      drawing.current = { tool, paint, last: p };
      onChange(img);
    } else if (tool === "fill") {
      floodFill(img, p.x, p.y, getPixel(img, p.x, p.y), paint, sel ?? undefined);
      onChange(img);
    } else if (tool === "line" || tool === "rect") {
      drawing.current = { tool, paint, start: p, base: cloneSheet(sheet) };
    }
  };

  const onMove = (e) => {
    const p = pixelAt(e);
    if (p && sheet) setHover({ x: p.x, y: p.y, cell: cellAt(surface, sheet, p.x, p.y) });
    if (pasting && p && clip) {
      setPasting({ x: p.x - (clip.w >> 1), y: p.y - (clip.h >> 1) });
      return;
    }
    const d = drawing.current;
    if (!d || !p) return;
    if (d.tool === "select") { setSel(normSel(d.start, p)); return; }
    if (d.tool === "pencil" || d.tool === "eraser") {
      const img = cloneSheet(sheet);
      drawLine(img, d.last.x, d.last.y, p.x, p.y, d.paint);
      d.last = p;
      onChange(img);
    } else if (d.tool === "line") {
      const img = cloneSheet(d.base);
      drawLine(img, d.start.x, d.start.y, p.x, p.y, d.paint);
      onChange(img);
    } else if (d.tool === "rect") {
      const img = cloneSheet(d.base);
      drawRect(img, d.start.x, d.start.y, p.x, p.y, d.paint);
      onChange(img);
    }
  };

  useEffect(() => {
    const onUp = () => { drawing.current = null; };
    window.addEventListener("mouseup", onUp);
    return () => window.removeEventListener("mouseup", onUp);
  }, []);

  // keyboard: undo/redo/copy/cut/paste/clear — only while this pane owns focus
  useEffect(() => {
    const onKey = (e) => {
      if (!rootRef.current || !rootRef.current.contains(document.activeElement)) return;
      const k = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) {
        if (e.key === "Escape") { setPasting(null); setSel(null); return; }
        if ((e.key === "Delete" || e.key === "Backspace") && sel) { e.preventDefault(); clearSel(); return; }
        return;
      }
      if (k === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
      else if ((k === "z" && e.shiftKey) || k === "y") { e.preventDefault(); redo(); }
      else if (k === "c" && sel) { e.preventDefault(); copySel(); }
      else if (k === "x" && sel) { e.preventDefault(); cutSel(); }
      else if (k === "v" && clip) { e.preventDefault(); pasteBegin(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo, sel, clip, copySel, cutSel, pasteBegin, clearSel]);

  // the host IDE can push a status message (import results, format warnings)
  const shownMsg = msg || message;

  if (!sheet) {
    return (
      <div className="sprite-empty">
        <p>no sprite sheet — builds use the built-in fallback sprite</p>
        {onNew && (
          <button className="tb-btn" onClick={onNew}>
            + new blank sheet ({surface.sheetW}×{surface.sheetH})
          </button>
        )}
      </div>
    );
  }

  // a fixed hardware palette replaces the free color picker
  const swatches = surface.palette || palette;
  const fixedPalette = !!surface.palette;

  return (
    <div className="sprite-editor" ref={rootRef} tabIndex={-1}>
      <div className="sprite-toolbar">
        {TOOLS.map((t) => (
          <button key={t.id} className={"tool " + (tool === t.id ? "sel" : "")}
            onClick={() => setTool(t.id)} title={t.tip} aria-label={t.tip}>{t.label}</button>
        ))}
        <span className="tb-gap" />
        <button className="tool" onClick={undo} disabled={histLen.u === 0} title="Undo (Ctrl+Z)">↶</button>
        <button className="tool" onClick={redo} disabled={histLen.r === 0} title="Redo (Ctrl+Shift+Z)">↷</button>
        <span className="tb-gap" />
        <button className="tool" onClick={copySel} disabled={!sel} title="Copy selection (Ctrl+C)">⧉</button>
        <button className="tool" onClick={cutSel} disabled={!sel} title="Cut selection (Ctrl+X)">✂</button>
        <button className="tool" onClick={pasteBegin} disabled={!clip} title="Paste (Ctrl+V) — rides the cursor; click to stamp, Esc cancels">📋</button>
        <span className="tb-sep" />
        {shownMsg && <span className="import-msg">{shownMsg}</span>}
        {onImport && <button className="tool wide" onClick={onImport} title="Import an image file">{importLabel}</button>}
        {onExport && <button className="tool wide" onClick={onExport} title="Export the sheet">{exportLabel}</button>}
        {extraTools}
        <label className="grid-toggle" title={`show the ${surface.cellW}px spr(n) cell grid`}>
          <input type="checkbox" checked={showGrid} onChange={(e) => setShowGrid(e.target.checked)} /> grid
        </label>
        <label className="zoom">zoom
          <input type="range" min="1" max="12" value={zoom} onChange={(e) => setZoom(+e.target.value)} />
          {zoom}x
        </label>
      </div>

      <div className="sprite-body">
        <div className="sprite-canvas-wrap">
          <div className="sprite-canvas-stack" style={{ width: sheet.width * zoomX, height: sheet.height * zoom }}>
            {/* the backing store stays 1:1 with the sheet; CSS stretches it to
                zoomX so fat pixels are a DISPLAY transform, never stored data */}
            <canvas ref={canvasRef} className="sprite-canvas"
              width={sheet.width} height={sheet.height}
              style={{ width: sheet.width * zoomX, height: sheet.height * zoom }}
              onMouseDown={onDown} onMouseMove={onMove} onMouseLeave={() => setHover(null)} />
            <canvas ref={overlayRef} className="sprite-overlay"
              width={sheet.width * zoomX} height={sheet.height * zoom}
              style={{ width: sheet.width * zoomX, height: sheet.height * zoom }} />
          </div>
          <div className="sprite-readout">
            {hover
              ? <span>x {hover.x} y {hover.y} · spr({hover.cell})</span>
              : <span className="dim">
                  {sheet.width}×{sheet.height} · {surface.cellLabel}, spr(0) top-left ·{" "}
                  {surface.colorRules?.note ?? `${MAX_COLORS} colors + transparent`}
                </span>}
          </div>
        </div>
        <div className="palette-col">
          <div className="palette-head">
            palette {fixedPalette ? swatches.length : `${palette.length}/${MAX_COLORS}`}
          </div>
          <div className="palette-grid">
            <button className={"pswatch trans " + (tool === "eraser" ? "sel" : "")}
              onClick={() => setTool("eraser")} title="transparent (eraser)" />
            {swatches.map((c) => (
              <button key={c} className={"pswatch " + (color === c && tool !== "eraser" ? "sel" : "")}
                style={{ background: colorHex(c) }} title={colorHex(c)}
                onClick={() => { setColor(c); if (tool === "eraser" || tool === "select") setTool("pencil"); }} />
            ))}
            {!fixedPalette && (
              <label className={"pswatch add" + (palette.length >= MAX_COLORS ? " full" : "")}
                title={palette.length >= MAX_COLORS ? `palette full (${MAX_COLORS})` : "pick a new color"}>
                +
                <input type="color" value={colorHex(color)}
                  onChange={(e) => { setColor(hexColor(e.target.value)); if (tool === "eraser" || tool === "select") setTool("pencil"); }} />
              </label>
            )}
          </div>
          <div className="palette-current" style={{ background: tool === "eraser" ? "transparent" : colorHex(color) }}>
            {tool === "eraser" ? "erase" : colorHex(color)}
          </div>
        </div>
      </div>
    </div>
  );
}

export default PixelEditor;
