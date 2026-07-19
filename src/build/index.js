// build/ — running compiler toolchains as WASM in the browser.
//
// Generalized from gametank_lua_web's proven cc65 runner (byte-identical carts
// vs the native toolchain). Everything cc65-specific is configuration, so the
// NES and C64 IDEs get in-browser cc65 by calling cc65Toolchain(), and a
// different toolchain needs only a new config object.

export { createToolRunner, cc65Toolchain } from "./tool-runner.js";
