// editor/ — the shared Monaco language service for luacretro IDEs.
//
// The compiler IS the language service: completions come from the SDK's own
// BUILTINS table and diagnostics from its real compile(), so there is no second
// grammar to keep in sync.

export {
  registerLuaLanguage,
  lintWithCompiler,
  setDiagnostics,
  signatureFor,
  paramListOf,
} from "./lua-language.js";
export { LuaEditor, default as default } from "./LuaEditor.jsx";
