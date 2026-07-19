// tool-runner.js — run a WASM compiler toolchain in the browser.
//
// This is the browser adaptation of the SDKs' compiler/wasm_worker.js runTool
// core. The difference is purely I/O: the node version reads inputs from and
// writes outputs to the host filesystem; here everything lives in an in-memory
// VFS the caller supplies (Map of vfsPath -> Uint8Array), and the toolchain's
// share tree is fetched from a staged public/ path.
//
// Load flow per tool: fetch the glue module + its .wasm once (cached), fetch the
// tool's needed share subdir once (cached), then per call: fresh Emscripten
// instance (emcc can't reuse across callMain), mount share + inputs into MEMFS,
// callMain, read outputs back. Same shape as the native toolchain; proven
// byte-identical there.
//
// Generalized from gametank_lua_web's proven cc65 runner. Everything
// cc65-specific became configuration (glue/share base URLs, which share subdirs
// each tool needs, which argv flags declare an output), so the NES and C64 IDEs
// get in-browser cc65 by configuration, and a different toolchain entirely
// (sdcc, wla, rgbds) by writing one config object.

/**
 * @typedef {object} ToolchainConfig
 * @property {string} glueBase   URL prefix holding `<tool>.js` + `<tool>.wasm`
 * @property {string} shareBase  URL prefix of the staged share tree; must hold
 *   a `manifest.json` of { subdir: [relPath, ...] } (a browser cannot list a
 *   directory at runtime, so staging emits the manifest)
 * @property {Record<string, string[]>} shareFor  tool -> share subdirs it needs
 *   (listing only what a tool actually reads keeps big target/ trees out)
 * @property {string} [vfsRoot]  where the share tree mounts inside the VFS.
 *   Defaults to `/<last path segment of shareBase's parent>`; pass it
 *   explicitly when the tool hardcodes an include prefix.
 * @property {string[]} [outputFlags]  argv flags whose NEXT argument names an
 *   output file to read back. Default: cc65's -o/-m/-Ln/--dbgfile.
 */

const DEFAULT_OUTPUT_FLAGS = ["-o", "-m", "-Ln", "--dbgfile"];

function ensureDir(FS, dir) {
  const parts = dir.split("/").filter(Boolean);
  let cur = "";
  for (const p of parts) {
    cur += "/" + p;
    try { FS.mkdir(cur); } catch { /* exists */ }
  }
}

/**
 * Build a browser tool runner for one toolchain.
 *
 * Caches are per-runner, so two toolchains in one page never collide.
 * @param {ToolchainConfig} config
 */
export function createToolRunner(config) {
  const {
    glueBase, shareBase, shareFor = {}, vfsRoot,
    outputFlags = DEFAULT_OUTPUT_FLAGS,
  } = config;

  const factoryCache = new Map();   // tool -> { factory, wasmBinary }
  const shareCache = new Map();     // subdir -> [{ vfs, bytes }]
  let shareManifest = null;         // { subdir: [relPaths] }

  // where the share tree lands in the VFS; tools resolve includes against it
  const root = vfsRoot || new URL(shareBase, "http://x/").pathname.replace(/\/share\/?$/, "");

  async function loadFactory(tool) {
    const hit = factoryCache.get(tool);
    if (hit) return hit;
    // The emscripten glue was built for node (-sENVIRONMENT=node); loaded as a
    // plain module in the browser it throws on `await import("module")`. That
    // code only runs when ENVIRONMENT_IS_NODE, which the glue hardcodes true.
    // So fetch the glue TEXT, flip the env flags to web/worker (the wasm is
    // untouched), and import it as a blob module. The web path never touches
    // node built-ins, and we pass wasmBinary + locateFile so it never fetches
    // the .wasm itself. This uses the SDK's proven-correct glue verbatim.
    const [glueText, wasmBinary] = await Promise.all([
      fetch(`${glueBase}/${tool}.js`).then((r) => r.text()),
      fetch(`${glueBase}/${tool}.wasm`).then((r) => r.arrayBuffer()).then((b) => new Uint8Array(b)),
    ]);
    const patched = glueText
      .replace("var ENVIRONMENT_IS_WORKER=false", "var ENVIRONMENT_IS_WORKER=true")
      .replace("var ENVIRONMENT_IS_NODE=true", "var ENVIRONMENT_IS_NODE=false");
    const blobUrl = URL.createObjectURL(new Blob([patched], { type: "text/javascript" }));
    let entry;
    try {
      const mod = await import(/* @vite-ignore */ blobUrl);
      entry = { factory: mod.default, wasmBinary };
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
    factoryCache.set(tool, entry);
    return entry;
  }

  // The share tree can't be listed at runtime in the browser, so we ship a
  // manifest (generated at build/stage time) of the files under each subdir.
  async function loadShareManifest() {
    if (shareManifest) return shareManifest;
    shareManifest = await fetch(`${shareBase}/manifest.json`).then((r) => r.json());
    return shareManifest;
  }

  async function loadShareSub(sub) {
    if (shareCache.has(sub)) return shareCache.get(sub);
    const manifest = await loadShareManifest();
    const rels = manifest[sub] ?? [];
    const files = await Promise.all(rels.map(async (rel) => {
      const bytes = new Uint8Array(
        await fetch(`${shareBase}/${sub}/${rel}`).then((r) => r.arrayBuffer()),
      );
      return { vfs: `${root}/${sub}/${rel}`, bytes };
    }));
    shareCache.set(sub, files);
    return files;
  }

  /**
   * Run one tool.
   * @param {string} tool   tool name (resolves to `<glueBase>/<tool>.js`)
   * @param {string[]} argv same argv you'd pass the native tool (VFS paths)
   * @param {Map<string,Uint8Array>} vfs input files, keyed by absolute VFS path
   * @returns {Promise<{ status:number, stderr:string, outputs:Map<string,Uint8Array> }>}
   */
  async function runTool(tool, argv, vfs) {
    const { factory, wasmBinary } = await loadFactory(tool);

    let log = "";
    let capturedExit = null;
    const mod = await factory({
      wasmBinary,
      noInitialRun: true,
      print: (m) => { log += m + "\n"; },
      printErr: (m) => { log += m + "\n"; },
      quit: (s, e) => { capturedExit = s; throw e ?? new Error("exit " + s); },
      onExit: (s) => { capturedExit = s; },
      // don't let the glue try to locate/fetch the .wasm; we passed wasmBinary
      locateFile: (p) => p,
    });
    const FS = mod.FS;

    // mount the share subdir(s) this tool needs (from cache)
    for (const sub of shareFor[tool] ?? []) {
      for (const { vfs: p, bytes } of await loadShareSub(sub)) {
        ensureDir(FS, p.replace(/\/[^/]*$/, ""));
        FS.writeFile(p, bytes);
      }
    }
    // mount the caller's input files
    for (const [p, bytes] of vfs) {
      ensureDir(FS, p.replace(/\/[^/]*$/, ""));
      FS.writeFile(p, bytes);
    }

    // detect declared outputs so we can read them back
    const outPaths = [];
    for (let i = 0; i < argv.length; i++) {
      if (outputFlags.includes(argv[i])) { outPaths.push(argv[i + 1]); i++; }
    }

    let status = 0;
    try { mod.callMain(argv); }
    catch (e) {
      if (e && typeof e === "object" && "status" in e) status = e.status;
      else if (capturedExit !== null) status = capturedExit;
      else status = status || 1;
    }
    if (capturedExit !== null && status === 0) status = capturedExit;
    if (mod.EXITSTATUS != null && status === 0) status = mod.EXITSTATUS;

    const outputs = new Map();
    for (const p of outPaths) {
      try { outputs.set(p, mod.FS.readFile(p)); }
      catch { /* tool may not have written it on failure */ }
    }

    // strip ANSI so downstream parsing matches native (the overflow regex etc.)
    return { status, stderr: log.replace(/\x1b\[[0-9;]*m/g, ""), outputs };
  }

  return { runTool, loadFactory, loadShareSub };
}

/**
 * The cc65 family (cc65/ca65/ld65) staged under a public/ prefix.
 *
 * Ready-made because it is the toolchain the 6502 IDEs share — GameTank today,
 * NES and C64 next. `base` is where staging put it (e.g. "/cc65").
 * @param {string} [base]
 */
export function cc65Toolchain(base = "/cc65") {
  return createToolRunner({
    glueBase: `${base}/wasm`,
    shareBase: `${base}/share`,
    // which share subdir(s) each tool needs (skip the big target/ tree)
    shareFor: { cc65: ["include"], ca65: ["asminc"], ld65: ["lib", "cfg"] },
    vfsRoot: base,
  });
}
