// vfs-env.js — the in-memory `env` the SDKs' build() drivers run against.
//
// Every luacretro SDK's build() is environment-agnostic by design: it reaches
// the outside world only through an injected `env` of fs/path/tool primitives
// (the node CLI supplies one backed by real fs + spawned tools). The browser
// supplies THIS one, backed by a Map of absolute path -> Uint8Array.
//
// Sharing it matters for more than line count: the byte-identity gates depend
// on the browser env behaving exactly like the node one in the corners that
// bite — `exists()` answering true for a DIRECTORY (build() guards `-I asminc`
// with it before any tool runs), `basename(p, ext)` stripping the extension,
// `extname` ignoring a leading dot. Each IDE re-deriving those is each IDE
// getting a chance to get one subtly wrong.
//
// The caller still owns everything genuinely per-platform: the VFS contents,
// the sdk/lib/asminc paths, and runTool.

const enc = new TextEncoder();
const dec = new TextDecoder();

/** posix path helpers — the browser has no node:path. */
export const pjoin = (...parts) => parts.join("/").replace(/\/+/g, "/");
export const pdirname = (p) => p.replace(/\/[^/]*$/, "") || "/";
export const pbasename = (p, ext) => {
  let b = p.replace(/^.*\//, "");
  if (ext && b.endsWith(ext)) b = b.slice(0, -ext.length);
  return b;
};
export const pextname = (p) => {
  const b = pbasename(p);
  const i = b.lastIndexOf(".");
  return i > 0 ? b.slice(i) : "";
};

/**
 * FNV-1a (doubled, hex) — build() keys its in-build object memos with this.
 * Cache key only; never an output byte, so the exact function is free to choose
 * as long as it is stable within a run.
 * @param {string|Uint8Array} data
 */
export function fnv1aHex(data) {
  const bytes = typeof data === "string" ? enc.encode(data) : data;
  let h1 = 0x811c9dc5 >>> 0, h2 = (0x811c9dc5 ^ 0x9e3779b9) >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    h1 = (Math.imul(h1 ^ bytes[i], 0x01000193)) >>> 0;
    h2 = (Math.imul(h2 ^ bytes[bytes.length - 1 - i], 0x01000193)) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}

/**
 * @typedef {object} VfsEnvOptions
 * @property {Map<string,Uint8Array>} vfs   the filesystem (absolute paths). The
 *   build MUTATES it: every intermediate and the final ROM land here.
 * @property {(tool:string, args:string[]) => {status:number, stdout?:string, stderr?:string}} runTool
 *   SYNCHRONOUS tool runner (see sync-tool.js — build() does not await).
 * @property {string} sdk        VFS dir holding the SDK's C/asm runtime
 * @property {string} lib        VFS path of the target .lib (nes.lib, c64.lib…)
 * @property {string} [asminc]   VFS dir of the cc65 asminc tree
 * @property {(msg:string)=>void} [log]
 * @property {(msg:string)=>void} [warn]
 * @property {boolean} [debug]
 */

/**
 * Build the `env` object an SDK's build() expects, over an in-memory VFS.
 * @param {VfsEnvOptions} opts
 */
export function createVfsEnv({ vfs, runTool, sdk, lib, asminc, log, warn, debug = false }) {
  const env = {
    readFile(p) {
      const b = vfs.get(p);
      if (!b) throw new Error(`ENOENT ${p}`);
      return b;
    },
    readText(p) { return dec.decode(env.readFile(p)); },
    writeFile(p, data) {
      vfs.set(p, typeof data === "string"
        ? enc.encode(data)
        : (data instanceof Uint8Array ? data : new Uint8Array(data)));
    },
    // A path exists if it is a file key OR a directory PREFIX of one. build()
    // guards `-I asminc` with env.exists(asminc), which is a directory, and a
    // naive vfs.has() would silently drop the include path — changing the
    // assembler's search order and, with it, the output bytes.
    exists(p) {
      if (vfs.has(p)) return true;
      const pre = p.endsWith("/") ? p : p + "/";
      for (const k of vfs.keys()) if (k.startsWith(pre)) return true;
      return false;
    },
    size(p) {
      const b = vfs.get(p);
      if (!b) throw new Error(`ENOENT ${p}`);
      return b.length;
    },
    mkdirp() { /* flat-key VFS — directories are implied by their files */ },
    join: pjoin, dirname: pdirname, basename: pbasename, extname: pextname,
    sdk,
    sdkFile: (name) => pjoin(sdk, name),
    lib,
    asminc,
    hash: fnv1aHex,
    log: log || (() => {}),
    warn: warn || (() => {}),
    debug,
    runTool,
  };
  return env;
}
