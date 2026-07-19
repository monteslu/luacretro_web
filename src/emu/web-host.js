// web-host.js — the browser presenter over romdev-core-host.
//
// This replaces the three hand-rolled in-page libretro hosts the IDEs used to
// carry (gpgx-host.js 399L, mgba-host.js 376L, gametank-host.js 318L). All the
// libretro wiring — env/video/audio/input callbacks, retro_load_game, the
// memory-region plumbing — now lives in romdev-core-host's LibretroHost, whose
// bytes-only contract (`loadCore({factory, wasmBinary})`, `loadMedia({bytes})`)
// is proven byte-identical to the node path by core-host's pure e2e test.
//
// What stays here is the genuinely BROWSER part, which core-host deliberately
// does not do:
//   - canvas presentation (decodePixelsInto -> ImageData blit)
//   - the Web Audio sink (drain state.audioRing at status.audioSampleRate)
//   - the rAF frame loop with pause/step hooks
//   - keyboard/gamepad button state -> the port input core-host wants
//
// The public surface is deliberately identical to the old per-IDE hosts so an
// EmulatorPane swaps by changing one import.

import { LibretroHost } from "romdev-core-host";
import { decodePixelsInto } from "romdev-core-host/framebuffer.js";

/** RETRO_MEMORY_SAVE_RAM — battery-backed cartridge RAM. */
const SAVE_RAM_ID = 0;

/** libretro RetroPad ids — the shared vocabulary for every IDE's button maps. */
export const PAD = {
  B: 0, Y: 1, SELECT: 2, START: 3, UP: 4, DOWN: 5, LEFT: 6, RIGHT: 7,
  A: 8, X: 9, L: 10, R: 11,
};

/** RetroPad id -> the port-input key name core-host's setInput expects. */
const PAD_ID_TO_NAME = {
  [PAD.B]: "b", [PAD.Y]: "y", [PAD.SELECT]: "select", [PAD.START]: "start",
  [PAD.UP]: "up", [PAD.DOWN]: "down", [PAD.LEFT]: "left", [PAD.RIGHT]: "right",
  [PAD.A]: "a", [PAD.X]: "x", [PAD.L]: "l", [PAD.R]: "r",
};

/**
 * Fetch an emscripten core glue + wasm and hand back the bytes-only pair
 * core-host's loadCore wants.
 *
 * The glue is emscripten output built for node; its node paths sit behind
 * ENVIRONMENT_IS_NODE guards, so we fetch the text, flip the flag to web, and
 * import it as a blob module. (Same trick the old per-IDE hosts used — it is
 * the one piece of core loading that is irreducibly browser-side.)
 *
 * @param {string} glueUrl
 * @param {string} wasmUrl
 * @returns {Promise<{ factory: Function, wasmBinary: Uint8Array }>}
 */
export async function fetchCoreFactory(glueUrl, wasmUrl) {
  const [glueText, wasmBinary] = await Promise.all([
    fetch(glueUrl).then((r) => r.text()),
    fetch(wasmUrl).then((r) => r.arrayBuffer()).then((b) => new Uint8Array(b)),
  ]);
  const patched = glueText.replace(/ENVIRONMENT_IS_NODE\s*=\s*true/, "ENVIRONMENT_IS_NODE=false");
  const blobUrl = URL.createObjectURL(new Blob([patched], { type: "text/javascript" }));
  let rawFactory;
  try {
    const mod = await import(/* @vite-ignore */ blobUrl);
    rawFactory = mod.default;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }

  // Force locateFile. The glue was imported as a BLOB module, so emscripten's
  // default "resolve <name>.wasm relative to my own URL" runs `new URL(...)`
  // against a blob: URL and throws before it ever notices we supplied
  // wasmBinary. core-host builds the factory options itself and doesn't forward
  // caller opts, so we wrap the factory rather than patch core-host: returning
  // the filename unchanged keeps findWasmBinary on a valid string, and the
  // preloaded bytes are what actually get instantiated.
  const factory = (opts = {}) => rawFactory({ locateFile: (p) => p, ...opts });
  return { factory, wasmBinary };
}

/**
 * @typedef {object} WebHostOptions
 * @property {string} coreGlueUrl   URL of the emscripten core glue .js
 * @property {string} coreWasmUrl   URL of the core .wasm
 * @property {string} platform      core-host platform id ("genesis", "gba", ...)
 * @property {number[]} [buttonMap] SDK button index -> RetroPad id
 * @property {Record<string, number>} [keyMap]  KeyboardEvent.code -> RetroPad id
 * @property {string} [mediaPath]   virtual path; its EXTENSION can select the
 *   machine on multi-system cores (gpgx reads .md as Genesis, otherwise SMS)
 * @property {number} [fpsFallback]
 * @property {number} [width]       native framebuffer width hint
 * @property {number} [height]
 */

/**
 * A running machine bound to a canvas. One host per loaded ROM.
 *
 * API surface is the union the three IDEs' EmulatorPanes consume:
 *   start/pause/resume/isPaused/reset/stepFrames/setButton/setPad/
 *   ramSize/readRam/writeRam/sramSize/readSram/writeSram/unlockAudio/dispose
 *   plus an assignable `pollPads`.
 */
export class WebHost {
  /** @param {WebHostOptions} opts */
  constructor(opts) {
    this.opts = opts;
    this.platform = opts.platform;
    this.buttonMap = opts.buttonMap || [];
    this.keyMap = opts.keyMap || {};

    /** @type {LibretroHost | null} */
    this.host = null;
    this.canvas = null;
    this.ctx = null;
    this.imageData = null;
    this.running = false;
    this._rafId = 0;

    this.buttons = new Uint8Array(16);     // keyboard state, by RetroPad id
    this.padButtons = new Uint8Array(16);  // gamepad state, polled per frame

    this.fbWidth = opts.width || 320;
    this.fbHeight = opts.height || 224;
    this.fps = opts.fpsFallback || 60;
    this.sampleRate = 44100;

    // audio ring: continuous, feeds one persistent node. Audio is a pure
    // CONSUMER of whatever frames the wall-clock-paced loop produces.
    this._audioCtx = null;
    this._audioNode = null;
    this._ring = null;
    this._ringCap = 0;
    this._ringWrite = 0;
    this._ringRead = 0;
    this._ringFill = 0;
    this._lastL = 0;
    this._lastR = 0;
    this._primed = false;
    this._drainedChunks = 0;

    /** @type {((out: Uint8Array) => void) | null} */
    this.pollPads = null;
  }

  /**
   * Load the core and a ROM. Optionally restore battery SRAM first.
   * @param {Uint8Array} romBytes
   * @param {Uint8Array | null} [sram]
   */
  async load(romBytes, sram = null) {
    const { factory, wasmBinary } = await fetchCoreFactory(this.opts.coreGlueUrl, this.opts.coreWasmUrl);
    const host = new LibretroHost({ log: () => {} });
    await host.loadCore({ factory, wasmBinary, platform: this.platform });
    await host.loadMedia({
      platform: this.platform,
      bytes: romBytes,
      ...(this.opts.mediaPath ? { path: this.opts.mediaPath } : {}),
    });
    this.host = host;

    const status = host.getStatus?.() || {};
    if (status.audioSampleRate) this.sampleRate = status.audioSampleRate;
    if (status.fps) this.fps = status.fps;
    if (status.width) this.fbWidth = status.width;
    if (status.height) this.fbHeight = status.height;

    // Restore battery SRAM before the first frame. writeSram goes through the
    // raw SAVE_RAM pointer, which is valid immediately even though the core
    // reports size 0 until the cart saves — see writeSram.
    if (sram && sram.length) this.writeSram(sram);
    return this;
  }

  /**
   * The raw emscripten module of the loaded core.
   *
   * Escape hatch, not the API: the IDEs' Playwright gates drive the core
   * directly (`host.mod._retro_run()`) to step frames deterministically with no
   * rAF or audio in the loop. Prefer stepFrames() in app code — this exists so
   * the existing suites keep testing the real core rather than a stub.
   *
   * `_retro_run` is wrapped to drain audio after each frame. The old per-IDE
   * hosts registered their own audio callback, so samples reached the host
   * DURING retro_run; with core-host owning the callbacks they accumulate in
   * `state.audioRing` instead and something has to move them. Draining here
   * keeps a bare `_retro_run()` behaving exactly as it used to — audio observable
   * per frame — instead of silently producing nothing.
   */
  get mod() {
    const mod = this.host ? this.host.mod : null;
    if (!mod || mod.__luacretroWrapped) return mod;
    const rawRun = mod._retro_run.bind(mod);
    mod._retro_run = () => { rawRun(); this._drainAudio(); };
    mod.__luacretroWrapped = true;
    return mod;
  }

  // ---- presentation --------------------------------------------------------

  /** @param {HTMLCanvasElement} canvas */
  start(canvas) {
    if (!this.host) throw new Error("load() a ROM before start()");
    this.canvas = canvas;
    canvas.width = this.fbWidth;
    canvas.height = this.fbHeight;
    this.ctx = canvas.getContext("2d", { alpha: false });
    this.ctx.imageSmoothingEnabled = false;
    this.imageData = this.ctx.createImageData(this.fbWidth, this.fbHeight);
    this.running = true;
    this._acc = 0;
    this._lastT = 0;
    this._loop();
  }

  pause() {
    this.running = false;
    if (this._rafId) cancelAnimationFrame(this._rafId);
    this._rafId = 0;
    if (this._audioCtx && this._audioCtx.state === "running") {
      try { this._audioCtx.suspend(); } catch { /* ignore */ }
    }
    this._resetRing();
  }

  resume() {
    if (this.running || !this.host) return;
    this.running = true;
    this._acc = 0;
    this._lastT = 0;
    if (this._audioCtx) { try { this._audioCtx.resume(); } catch { /* ignore */ } }
    this._loop();
  }

  isPaused() { return !this.running && !!this.host; }

  reset() { if (this.host) this.host.reset(); }

  /** Step exactly n frames with no rAF/audio (tests + thumbnails). */
  stepFrames(n) {
    if (!this.host) return;
    this._applyInput();
    this.host.stepFrames(n);
    this._drainAudio();
    this._present();
  }

  _loop = (now) => {
    if (!this.running || !this.host) return;
    if (this.pollPads) this.pollPads(this.padButtons);
    this._applyInput();
    if (typeof now !== "number") now = performance.now();

    // ALWAYS pace off the wall clock. An audio-clock-paced variant FROZE the
    // game: if the sink hadn't started draining (AudioContext resume race) the
    // ring stayed full, so the "run until the ring needs more" loop ran the
    // core ZERO times per rAF. Wall-clock pacing can never stall on audio state.
    let ran = false;
    if (!this._lastT) this._lastT = now;
    this._acc += now - this._lastT;
    this._lastT = now;
    if (this._acc > 250) this._acc = 250;   // dropped-tab catch-up cap
    const frameMs = 1000 / this.fps;
    let budget = 4;
    while (this._acc >= frameMs && budget-- > 0) {
      this._acc -= frameMs;
      this.host.stepFrames(1);
      ran = true;
    }
    if (this._acc > frameMs * 4) this._acc = 0;
    if (ran) { this._drainAudio(); this._present(); }
    this._rafId = requestAnimationFrame(this._loop);
  };

  _present() {
    if (!this.host || !this.ctx) return;
    let f;
    try { f = this.host.getFramebuffer(); } catch { return; }
    if (!f || !f.width || !f.height) return;
    const { width, height, pitch, format, pixels } = f;
    if (width !== this.imageData.width || height !== this.imageData.height) {
      this.canvas.width = width;
      this.canvas.height = height;
      this.imageData = this.ctx.createImageData(width, height);
      this.fbWidth = width;
      this.fbHeight = height;
    }
    decodePixelsInto(this.imageData.data, width, height, pixels, pitch, format);
    this.ctx.putImageData(this.imageData, 0, 0);
  }

  // ---- input ---------------------------------------------------------------

  /** Push current keyboard|gamepad state into the core as a port input. */
  _applyInput() {
    if (!this.host) return;
    const port0 = {};
    for (let id = 0; id < 16; id++) {
      if (this.buttons[id] || this.padButtons[id]) {
        const name = PAD_ID_TO_NAME[id];
        if (name) port0[name] = true;
      }
    }
    this.host.setInput({ ports: [port0] });
  }

  /** Set an SDK button index (the IDE's own numbering) down/up. */
  setButton(i, down) {
    const id = this.buttonMap[i];
    if (id !== undefined) this.buttons[id] = down ? 1 : 0;
  }

  /** Set a RetroPad id directly. */
  setPad(padId, down) { this.buttons[padId] = down ? 1 : 0; }

  // ---- memory --------------------------------------------------------------

  ramSize() {
    if (!this.host) return 0;
    try { return this.host.regionSize("system_ram") || 0; } catch { return 0; }
  }

  readRam(off, len) {
    if (!this.host) return new Uint8Array(0);
    const size = this.ramSize();
    const n = Math.max(0, Math.min(len, size - off));
    if (n <= 0) return new Uint8Array(0);
    try { return this.host.readMemory("system_ram", off, n); } catch { return new Uint8Array(0); }
  }

  writeRam(off, value) {
    if (!this.host || off < 0 || off >= this.ramSize()) return;
    try { this.host.writeMemory("system_ram", off, new Uint8Array([value & 0xff])); } catch { /* ignore */ }
  }

  sramSize() {
    if (!this.host) return 0;
    try { return this.host.regionSize("save_ram") || 0; } catch { return 0; }
  }

  /** Battery SRAM as the core currently holds it (empty until the cart saves). */
  readSram() {
    const mod = this.host?.mod;
    if (!mod) return new Uint8Array(0);
    const ptr = mod._retro_get_memory_data(SAVE_RAM_ID);
    const size = mod._retro_get_memory_size(SAVE_RAM_ID);
    if (!ptr || !size) return new Uint8Array(0);
    return mod.HEAPU8.slice(ptr, ptr + size);
  }

  /**
   * Restore battery SRAM.
   *
   * Deliberately goes through the raw SAVE_RAM pointer rather than core-host's
   * writeMemory. gpgx reports memory_size(SAVE_RAM)=0 until the cart's own save
   * code has run, while the buffer itself is allocated and its POINTER is valid
   * from the moment the game loads. writeMemory bounds-checks against that
   * reported size, so a pre-run restore would be rejected and the save silently
   * lost — which is exactly the round-trip this backs. The pointer is the
   * durable fact here; the size is not.
   */
  writeSram(bytes) {
    const mod = this.host?.mod;
    if (!mod || !bytes || !bytes.length) return;
    const ptr = mod._retro_get_memory_data(SAVE_RAM_ID);
    if (!ptr) return;
    const size = mod._retro_get_memory_size(SAVE_RAM_ID) || bytes.length;
    mod.HEAPU8.set(bytes.subarray(0, size), ptr);
  }

  // ---- audio ---------------------------------------------------------------

  unlockAudio() {
    if (!this._audioCtx) this._initAudio();
    if (this._audioCtx && this._audioCtx.state === "suspended") this._audioCtx.resume();
  }

  _initAudio() {
    const AC = window.AudioContext || window.webkitAudioContext;
    this._audioCtx = new AC();
    const rate = this._audioCtx.sampleRate;
    this._resampleStep = this.sampleRate / rate;
    this._resamplePos = 0;
    this._ringCap = Math.ceil(this.sampleRate * 0.5);
    this._ring = new Float32Array(this._ringCap * 2);
    this._resetRing();
    const BUF = 2048;
    const node = this._audioCtx.createScriptProcessor(BUF, 0, 2);
    node.onaudioprocess = (e) => this._pullAudio(e.outputBuffer);
    node.connect(this._audioCtx.destination);
    this._audioNode = node;
  }

  _resetRing() {
    this._ringWrite = this._ringRead = this._ringFill = 0;
    this._resamplePos = 0;
    this._primed = false;
  }

  /**
   * Move whatever the core produced this step out of core-host's audioRing and
   * into our resampling ring. The core-host ring is an array of interleaved S16
   * chunks; we always clear it so it cannot grow without bound even when no
   * AudioContext exists yet (audio locked before first user gesture).
   */
  _drainAudio() {
    const ring = this.host?.state?.audioRing;
    if (!ring || !ring.length) return;
    // Always hand every chunk to _pushAudio, even with no AudioContext yet
    // (audio stays locked until the first user gesture). _pushAudio no-ops on
    // the ring in that case, but it is the ONE place core output passes
    // through, which is what callers tap to observe what the core produced.
    for (const chunk of ring) this._pushAudio(chunk, chunk.length >> 1);
    // Always clear, context or not, so the core-host ring cannot grow unbounded.
    ring.length = 0;
  }

  _pushAudio(interleaved, frames) {
    if (!this._audioCtx) return;
    const ring = this._ring, cap = this._ringCap;
    let w = this._ringWrite;
    for (let i = 0; i < frames; i++) {
      if (this._ringFill >= cap) break;
      ring[w * 2] = interleaved[i * 2] / 32768;
      ring[w * 2 + 1] = interleaved[i * 2 + 1] / 32768;
      w = (w + 1) % cap;
      this._ringFill++;
    }
    this._ringWrite = w;
    if (!this._primed && this._ringFill >= this._ringCap / 4) this._primed = true;
  }

  _pullAudio(outBuf) {
    const L = outBuf.getChannelData(0), R = outBuf.getChannelData(1);
    const n = outBuf.length;
    const ring = this._ring, cap = this._ringCap, step = this._resampleStep;
    if (!this._primed) { L.fill(this._lastL); R.fill(this._lastR); return; }
    let r = this._ringRead, frac = this._resamplePos;
    for (let i = 0; i < n; i++) {
      if (this._ringFill < 2 && frac >= 1) { L[i] = this._lastL; R[i] = this._lastR; continue; }
      const i0 = r, i1 = (r + 1) % cap;
      const l = ring[i0 * 2] + (ring[i1 * 2] - ring[i0 * 2]) * frac;
      const rr = ring[i0 * 2 + 1] + (ring[i1 * 2 + 1] - ring[i0 * 2 + 1]) * frac;
      L[i] = this._lastL = l; R[i] = this._lastR = rr;
      frac += step;
      while (frac >= 1 && this._ringFill > 1) { frac -= 1; r = (r + 1) % cap; this._ringFill--; }
    }
    this._ringRead = r;
    this._resamplePos = frac;
    if (this._ringFill <= 1) this._primed = false;
  }

  dispose() {
    this.pause();
    if (this.host) {
      try { this.host.unloadMedia(); } catch { /* ignore */ }
      this.host = null;
    }
    if (this._audioNode) {
      try { this._audioNode.disconnect(); this._audioNode.onaudioprocess = null; } catch { /* ignore */ }
      this._audioNode = null;
    }
    if (this._audioCtx) {
      try { this._audioCtx.close(); } catch { /* ignore */ }
      this._audioCtx = null;
    }
  }
}
