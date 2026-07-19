// lua-language.js — the shared Monaco language service for the luacretro family.
//
// Every luacretro IDE (gbalua, mdlua, gtlua, and the NES/C64 ones to come) had
// hand-rolled the same thing in its own Editor.jsx: walk the SDK's BUILTINS
// table, turn each entry into a Monaco completion, add the lifecycle callbacks,
// and push the compiler's diagnostics in as markers. This is that, once.
//
// The design principle the IDEs share and this preserves: THE COMPILER IS THE
// LANGUAGE SERVICE. Completions come from the SDK's own builtins table and
// diagnostics from running its real compile() on a debounce, so there is no
// second grammar to drift. When an SDK gains a verb, the editor knows about it
// on the next dependency bump — no edit here.
//
// Everything platform-specific arrives as options; this module knows nothing
// about any particular console.

/**
 * @typedef {object} BuiltinDef
 * @property {Array<[string, boolean]>} [params]  [kind, optional] pairs
 * @property {string} [ret]
 * @property {string} [special]
 *
 * @typedef {object} SignatureOverride
 * @property {string} sig   the parenthesized arg list, e.g. "(x, y, [col])"
 * @property {string} doc   one-line description
 *
 * @typedef {object} TierSpec
 * @property {(name: string, def: BuiltinDef) => (string|number)} [rank]
 *   Sort bucket for a top-level builtin. Lower sorts first. Preserves each
 *   IDE's curated-verbs-above-raw-SDK-verbs ordering.
 * @property {(name: string, def: BuiltinDef) => (string|number)} [memberRank]
 *   Same, for `<ns>.*` members.
 *
 * @typedef {object} LuaLanguageOptions
 * @property {Record<string, BuiltinDef>} builtins   the SDK's BUILTINS table
 * @property {string[]} [callbacks]                  lifecycle callback names
 * @property {Record<string, BuiltinDef>} [members]  the `<ns>.*` table
 * @property {string} [memberNs]                     the namespace name, e.g. "gt"
 * @property {string[]} [extraBuiltins]  names to offer that aren't in the table
 * @property {Record<string, [string, string]|SignatureOverride>} [docs]
 *   hand-written signatures/docs keyed by name (or "<ns>.<name>"); they win over
 *   the generated ones
 * @property {TierSpec} [tiers]
 * @property {(name: string, def: BuiltinDef) => string} [detailFor]
 *   optional per-item `detail` suffix (e.g. marking raw-SDK verbs)
 * @property {(name: string, def: BuiltinDef) => string} [documentationFor]
 * @property {string} [owner]   marker owner id, e.g. "mdlua" (default "luacretro")
 * @property {string} [callbackDoc]  documentation string for callback items
 */

/** Normalize a docs entry to {sig, doc}. Accepts the ["(a, b)", "text"] form. */
function normalizeDoc(entry) {
  if (!entry) return null;
  if (Array.isArray(entry)) return { sig: entry[0], doc: entry[1] || "" };
  return { sig: entry.sig, doc: entry.doc || "" };
}

/** "(x, y, [col])" from a def's param-kind table. */
export function paramListOf(def) {
  const params = (def?.params || []).map(([kind, opt]) => (opt ? `[${kind}]` : kind));
  return `(${params.join(", ")})`;
}

/**
 * The full signature label for a callee, preferring a hand-written doc entry
 * over the compiler's param-kind table.
 * @returns {{ label: string, doc: string } | null}
 */
export function signatureFor(callee, opts) {
  const { builtins = {}, members = {}, memberNs, docs = {} } = opts;
  const named = normalizeDoc(docs[callee]);
  if (named) return { label: callee + named.sig, doc: named.doc };
  const isMember = memberNs && callee.startsWith(memberNs + ".");
  const def = isMember ? members[callee.slice(memberNs.length + 1)] : builtins[callee];
  if (!def || !def.params) return null;
  return { label: callee + paramListOf(def), doc: "" };
}

/**
 * Build the top-level completion items (builtins + callbacks + the namespace
 * object itself) once, at registration time.
 */
function topLevelItems(monaco, opts) {
  const {
    builtins = {}, callbacks = [], extraBuiltins = [], docs = {},
    members, memberNs, tiers = {}, detailFor, documentationFor,
    callbackDoc = "lifecycle callback",
  } = opts;
  const K = monaco.languages.CompletionItemKind;
  const SNIPPET = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;
  const items = [];
  const seen = new Set();

  for (const [name, def] of Object.entries(builtins)) {
    // `special` entries are real verbs with compiler-side handling rather than
    // a param table; keep them, skip anything that is not a callable def.
    if (!def || typeof def !== "object" || !(def.params || def.special)) continue;
    seen.add(name);
    const named = normalizeDoc(docs[name]);
    const sig = named ? name + named.sig : name + paramListOf(def);
    const rank = tiers.rank ? String(tiers.rank(name, def)) : "";
    items.push({
      label: name,
      kind: K.Function,
      detail: sig + (detailFor ? detailFor(name, def) : ""),
      insertText: def.params?.length ? `${name}($0)` : `${name}()`,
      insertTextRules: SNIPPET,
      documentation: named ? named.doc : (documentationFor ? documentationFor(name, def) : undefined),
      sortText: rank + name,
    });
  }

  // names an IDE wants offered that its table does not carry as callable defs
  for (const name of extraBuiltins) {
    if (seen.has(name)) continue;
    seen.add(name);
    const named = normalizeDoc(docs[name]);
    items.push({
      label: name,
      kind: K.Function,
      detail: named ? name + named.sig : name,
      insertText: `${name}($0)`,
      insertTextRules: SNIPPET,
      documentation: named ? named.doc : undefined,
      sortText: (tiers.rank ? String(tiers.rank(name, {})) : "") + name,
    });
  }

  for (const cb of callbacks) {
    items.push({
      label: cb,
      kind: K.Event,
      detail: `function ${cb}() … end`,
      insertText: `function ${cb}()\n\t$0\nend`,
      insertTextRules: SNIPPET,
      documentation: callbackDoc,
      // callbacks are always top-tier: they are the skeleton of every cart
      sortText: (tiers.rank ? "0" : "") + cb,
    });
  }

  if (memberNs && members) {
    items.push({
      label: memberNs,
      kind: K.Module,
      insertText: memberNs,
      detail: `${memberNs}.* API namespace`,
    });
  }
  return items;
}

/** Build the `<ns>.` member items once. */
function memberItems(monaco, opts) {
  const { members = {}, memberNs, docs = {}, tiers = {} } = opts;
  const K = monaco.languages.CompletionItemKind;
  return Object.entries(members).map(([name, def]) => {
    const qualified = `${memberNs}.${name}`;
    const named = normalizeDoc(docs[qualified]);
    const rank = tiers.memberRank ? String(tiers.memberRank(name, def)) : "";
    return {
      label: name,
      kind: K.Method,
      insertText: name,
      sortText: rank + "_" + name,
      detail: named ? qualified + named.sig : qualified + paramListOf(def),
      documentation: named ? named.doc : undefined,
    };
  });
}

/**
 * Find the innermost unclosed `(` before the cursor and count the commas at its
 * depth — that comma count is the active argument index.
 * @returns {{ callee: string, activeParameter: number } | null}
 */
function calleeAtCursor(model, position, memberNs) {
  const startLine = Math.max(1, position.lineNumber - 4);
  const text = model.getValueInRange({
    startLineNumber: startLine, startColumn: 1,
    endLineNumber: position.lineNumber, endColumn: position.column,
  });
  let depth = 0, open = -1, commas = 0;
  for (let i = text.length - 1; i >= 0; i--) {
    const c = text[i];
    if (c === ")") depth++;
    else if (c === "(") {
      if (depth === 0) { open = i; break; }
      depth--;
    } else if (c === "," && depth === 0) commas++;
  }
  if (open < 0) return null;
  const head = text.slice(0, open);
  const re = memberNs ? new RegExp(`(${memberNs}\\.\\w+|\\w+)\\s*$`) : /(\w+)\s*$/;
  const m = head.match(re);
  if (!m) return null;
  return { callee: m[1], activeParameter: commas };
}

// Registration is tracked OUTSIDE the monaco object. An IDE that imports the
// editor core as a namespace (`import * as monaco from
// "monaco-editor/esm/vs/editor/editor.api"`) gets a frozen Module object, and
// stashing a marker property on it throws "Cannot assign to property of [object
// Module]".
const registered = new WeakMap();

/**
 * Register the luacretro Lua language layer on a Monaco instance: completions,
 * signature help, and hover, all derived from one SDK manifest.
 *
 * Idempotent per Monaco instance — safe to call from every editor mount.
 *
 * @param {any} monaco
 * @param {LuaLanguageOptions} opts
 * @returns {{ dispose: () => void }}
 */
export function registerLuaLanguage(monaco, opts) {
  const prior = registered.get(monaco);
  if (prior) return prior;

  const { members, memberNs } = opts;
  const items = topLevelItems(monaco, opts);
  const mItems = memberNs && members ? memberItems(monaco, opts) : [];
  const memberRe = memberNs ? new RegExp(`\\b${memberNs}\\.\\w*$`) : null;
  const disposables = [];

  disposables.push(monaco.languages.registerCompletionItemProvider("lua", {
    triggerCharacters: memberNs ? ["."] : undefined,
    provideCompletionItems(model, position) {
      const word = model.getWordUntilPosition(position);
      const range = {
        startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
        startColumn: word.startColumn, endColumn: word.endColumn,
      };
      if (memberRe) {
        const line = model.getValueInRange({
          startLineNumber: position.lineNumber, startColumn: 1,
          endLineNumber: position.lineNumber, endColumn: position.column,
        });
        if (memberRe.test(line)) {
          return { suggestions: mItems.map((i) => ({ ...i, range })) };
        }
      }
      return { suggestions: items.map((i) => ({ ...i, range })) };
    },
  }));

  disposables.push(monaco.languages.registerSignatureHelpProvider("lua", {
    signatureHelpTriggerCharacters: ["(", ","],
    signatureHelpRetriggerCharacters: [","],
    provideSignatureHelp(model, position) {
      const at = calleeAtCursor(model, position, memberNs);
      if (!at) return null;
      const sig = signatureFor(at.callee, opts);
      if (!sig) return null;
      const argsPart = sig.label.slice(sig.label.indexOf("(") + 1, -1);
      const params = argsPart.length
        ? argsPart.split(",").map((a) => ({ label: a.trim() }))
        : [];
      return {
        value: {
          signatures: [{ label: sig.label, documentation: sig.doc, parameters: params }],
          activeSignature: 0,
          activeParameter: Math.min(at.activeParameter, Math.max(0, params.length - 1)),
        },
        dispose() {},
      };
    },
  }));

  disposables.push(monaco.languages.registerHoverProvider("lua", {
    provideHover(model, position) {
      const word = model.getWordAtPosition(position);
      if (!word) return null;
      // hovering a member resolves against the namespace, not the bare name
      let callee = word.word;
      if (memberNs) {
        const before = model.getValueInRange({
          startLineNumber: position.lineNumber, startColumn: 1,
          endLineNumber: position.lineNumber, endColumn: word.startColumn,
        });
        if (new RegExp(`\\b${memberNs}\\.$`).test(before)) callee = `${memberNs}.${word.word}`;
      }
      const sig = signatureFor(callee, opts);
      if (!sig) return null;
      const contents = [{ value: "```lua\n" + sig.label + "\n```" }];
      if (sig.doc) contents.push({ value: sig.doc });
      return {
        range: new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn),
        contents,
      };
    },
  }));

  const handle = {
    dispose() {
      for (const d of disposables) d.dispose();
      registered.delete(monaco);
    },
  };
  registered.set(monaco, handle);
  return handle;
}

/**
 * Run an SDK compile() and push its diagnostics into Monaco as markers.
 *
 * The compile function is INJECTED: each SDK's compile() forces its own target
 * descriptor, so this never needs to know (or pass) a platform.
 *
 * @param {any} monaco
 * @param {any} editor
 * @param {(src: string) => { diagnostics?: Array<object> }} compile
 * @param {string} src
 * @param {string} [owner]
 */
export function lintWithCompiler(monaco, editor, compile, src, owner = "luacretro") {
  if (!monaco || !editor) return;
  const model = editor.getModel();
  if (!model) return;
  let res;
  try { res = compile(src); }
  catch (e) { res = { diagnostics: [{ line: 1, col: 1, severity: "error", message: e.message }] }; }
  setDiagnostics(monaco, editor, res?.diagnostics, owner);
}

/**
 * Push an already-computed diagnostics array into Monaco as markers. For IDEs
 * that compile elsewhere (a worker, a build pipeline) and pass results down.
 */
export function setDiagnostics(monaco, editor, diagnostics, owner = "luacretro") {
  if (!monaco || !editor) return;
  const model = editor.getModel();
  if (!model) return;
  const sev = (s) => (
    s === "error" ? monaco.MarkerSeverity.Error
      : s === "warning" ? monaco.MarkerSeverity.Warning
        : monaco.MarkerSeverity.Info
  );
  const markers = (diagnostics || []).map((d) => ({
    severity: sev(d.severity),
    message: d.message,
    startLineNumber: d.line || 1,
    endLineNumber: d.line || 1,
    startColumn: d.col || 1,
    endColumn: (d.col || 1) + 1,
  }));
  monaco.editor.setModelMarkers(model, owner, markers);
}
