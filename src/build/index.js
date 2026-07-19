// build/ — running compiler toolchains as WASM in the browser.
//
// Generalized from gametank_lua_web's proven cc65 runner (byte-identical carts
// vs the native toolchain). Everything cc65-specific is configuration, so the
// NES and C64 IDEs get in-browser cc65 by calling cc65Toolchain(), and a
// different toolchain needs only a new config object.

export { createToolRunner, cc65Toolchain } from "./tool-runner.js";

// The SYNCHRONOUS path: the SDKs' build() drivers call their tools without
// awaiting, so a Web Worker that wants to drive the REAL build() (the thing
// that makes browser output byte-identical to the CLI) needs a sync runner and
// a sync fs. sync-tool.js runs a pre-compiled WebAssembly.Module; vfs-env.js is
// the in-memory `env` build() expects.
export { runWasmTool } from "./sync-tool.js";
export { createVfsEnv, fnv1aHex, pjoin, pdirname, pbasename, pextname } from "./vfs-env.js";
