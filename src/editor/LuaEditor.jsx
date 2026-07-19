// LuaEditor.jsx — the shared Monaco editor component.
//
// Wraps @monaco-editor/react with the luacretro language layer plus the two
// diagnostics modes the IDEs use:
//   - `compile` given: debounce the SDK's real compile() on every edit and push
//     its diagnostics as markers (gbalua, mdlua).
//   - `diagnostics` given: the IDE compiles elsewhere and hands results down
//     (gtlua, whose build pipeline already has them).
// Both end in the same setModelMarkers call.

import { useRef, useCallback, useEffect } from "react";
import MonacoEditor from "@monaco-editor/react";
import { registerLuaLanguage, lintWithCompiler, setDiagnostics } from "./lua-language.js";

const DEFAULT_OPTIONS = {
  minimap: { enabled: false },
  fontSize: 13,
  tabSize: 2,
  scrollBeyondLastLine: false,
  automaticLayout: true,
};

/**
 * @param {object} props
 * @param {string} props.value
 * @param {(v: string) => void} props.onChange
 * @param {object} props.language        LuaLanguageOptions for registerLuaLanguage
 * @param {(src: string) => object} [props.compile]  SDK compile() for live diagnostics
 * @param {Array<object>} [props.diagnostics]  pre-computed diagnostics (alternative)
 * @param {() => void} [props.onPlay]    bound to Ctrl/Cmd+Enter and Ctrl/Cmd+R
 * @param {object} [props.apiRef]        receives { insert(text) } for the HW panes
 * @param {string} [props.theme]
 * @param {number} [props.debounceMs]
 * @param {object} [props.options]       extra Monaco options, merged last
 * @param {(monaco: any) => void} [props.beforeMount]
 * @param {(editor: any, monaco: any) => void} [props.onMount]
 * @param {string} [props.className]
 */
export function LuaEditor({
  value, onChange, language, compile, diagnostics,
  onPlay, apiRef, theme = "vs-dark", debounceMs = 300,
  options, beforeMount, onMount, className,
}) {
  const monacoRef = useRef(null);
  const editorRef = useRef(null);
  const timerRef = useRef(0);
  const playRef = useRef(onPlay);
  playRef.current = onPlay;
  const owner = language?.owner || "luacretro";

  // imperative insert-at-cursor, used by the hardware/asset panes to drop a
  // generated snippet into the source.
  useEffect(() => {
    if (!apiRef) return;
    apiRef.current = {
      insert: (text) => {
        const editor = editorRef.current;
        if (!editor) return;
        const sel = editor.getSelection();
        editor.executeEdits("insert-snippet", [{ range: sel, text, forceMoveMarkers: true }]);
        editor.focus();
      },
    };
  }, [apiRef]);

  const lint = useCallback((src) => {
    if (!compile) return;
    lintWithCompiler(monacoRef.current, editorRef.current, compile, src, owner);
  }, [compile, owner]);

  const handleChange = useCallback((v) => {
    onChange(v ?? "");
    if (!compile) return;
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => lint(v ?? ""), debounceMs);
  }, [onChange, lint, compile, debounceMs]);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  // pre-computed diagnostics: push whenever they change
  useEffect(() => {
    if (compile || !diagnostics) return;
    setDiagnostics(monacoRef.current, editorRef.current, diagnostics, owner);
  }, [diagnostics, compile, owner]);

  return (
    <MonacoEditor
      className={className}
      height="100%"
      language="lua"
      theme={theme}
      value={value}
      onChange={handleChange}
      beforeMount={(monaco) => {
        registerLuaLanguage(monaco, language);
        beforeMount?.(monaco);
      }}
      onMount={(editor, monaco) => {
        editorRef.current = editor;
        monacoRef.current = monaco;
        registerLuaLanguage(monaco, language);
        if (playRef.current) {
          // Ctrl/Cmd+Enter and Ctrl/Cmd+R both trigger Play.
          editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => playRef.current?.());
          editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyR, () => playRef.current?.());
        }
        if (compile) lint(editor.getValue());
        else if (diagnostics) setDiagnostics(monaco, editor, diagnostics, owner);
        onMount?.(editor, monaco);
      }}
      options={{ ...DEFAULT_OPTIONS, ...options }}
    />
  );
}

export default LuaEditor;
