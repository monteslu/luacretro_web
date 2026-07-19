// gamepad.js — Gamepad API -> a console pad, with per-controller remapping.
//
// Each IDE used to carry its own near-identical copy of this (111-115 lines
// x3). The only genuinely per-console facts are the INPUT TABLE (which console
// inputs exist and which RetroPad id each sends) and the localStorage prefix,
// so those are the parameters and everything else is shared.
//
// A "standard"-layout pad (Xbox/PS) works with no setup via the IDE's supplied
// defaults; anything non-standard walks the remap flow (GamepadMapper.jsx) and
// the result is saved per-controller id.
//
// A mapping is { id, binds: { UP: src, ... } } where src is
//   { kind: "button", index } | { kind: "axis", index, dir: +1|-1 }
// dir handles d-pads-on-an-axis and analog sticks reported as axes.

const BUTTON_ON = 0.5;
const AXIS_ON = 0.5;

export { BUTTON_ON, AXIS_ON };

/**
 * @typedef {object} InputSpec
 * @property {string} key    stable bind key, e.g. "UP", "A"
 * @property {string} label  human label shown in the remap walk
 * @property {number} pad    the RetroPad id this input sends
 *
 * @typedef {object} GamepadConfig
 * @property {InputSpec[]} inputs               console inputs, in remap order
 * @property {Record<string, object>} standardBinds  defaults for standard pads
 * @property {string} storagePrefix             localStorage key prefix
 * @property {boolean} [analogDpad]  left stick also drives the d-pad on standard
 *   pads (needs UP/DOWN/LEFT/RIGHT in the input table). Default true.
 */

/**
 * Build the gamepad helpers for one console.
 * @param {GamepadConfig} config
 */
export function createGamepad(config) {
  const { inputs, standardBinds, storagePrefix, analogDpad = true } = config;
  const padOf = (key) => inputs.find((i) => i.key === key)?.pad;

  function loadMapping(id) {
    try {
      const j = localStorage.getItem(storagePrefix + id);
      return j ? JSON.parse(j) : null;
    } catch { return null; }
  }
  function saveMapping(mapping) {
    try { localStorage.setItem(storagePrefix + mapping.id, JSON.stringify(mapping)); return true; }
    catch { return false; }
  }
  function removeMapping(id) {
    try { localStorage.removeItem(storagePrefix + id); return true; } catch { return false; }
  }

  /**
   * The binds a controller should use now: a saved custom map wins; else the
   * standard defaults if the browser recognizes the layout; else null
   * (unmapped — contributes nothing until the user maps it).
   */
  function bindsFor(gp) {
    const saved = loadMapping(gp.id);
    if (saved) return saved.binds;
    if (gp.mapping === "standard" || gp.mapping === "xbox") return standardBinds;
    return null;
  }

  /** Is one source (button/axis) currently active on this raw gamepad? */
  function srcActive(gp, src) {
    if (!src) return false;
    if (src.kind === "button") {
      const b = gp.buttons[src.index];
      return !!b && (b.pressed || b.value > BUTTON_ON);
    }
    const v = gp.axes[src.index] ?? 0;
    return src.dir > 0 ? v > AXIS_ON : v < -AXIS_ON;
  }

  const pads = () => (navigator.getGamepads ? navigator.getGamepads() : []);

  /**
   * Poll every connected gamepad and OR their inputs into one RetroPad state
   * array (indexed by RetroPad id). Left stick doubles as the d-pad for
   * standard pads. Returns the filled array.
   */
  function pollGamepads(out = new Uint8Array(16)) {
    out.fill(0);
    for (const gp of pads()) {
      if (!gp) continue;
      const binds = bindsFor(gp);
      if (!binds) continue;
      for (const inp of inputs) if (srcActive(gp, binds[inp.key])) out[inp.pad] = 1;
      if (analogDpad && binds === standardBinds) {
        const ax = gp.axes[0] ?? 0, ay = gp.axes[1] ?? 0;
        const L = padOf("LEFT"), R = padOf("RIGHT"), U = padOf("UP"), D = padOf("DOWN");
        if (ax < -AXIS_ON && L !== undefined) out[L] = 1;
        if (ax > AXIS_ON && R !== undefined) out[R] = 1;
        if (ay < -AXIS_ON && U !== undefined) out[U] = 1;
        if (ay > AXIS_ON && D !== undefined) out[D] = 1;
      }
    }
    return out;
  }

  /**
   * Poll into the by-KEY shape some IDEs consume instead of a RetroPad array.
   * `active` is every connected pad (for the "needs mapping" prompt).
   * @returns {{ pressed: Set<string>, active: Gamepad[] }}
   */
  function pollPressed() {
    const pressed = new Set();
    const active = [];
    for (const gp of pads()) {
      if (!gp) continue;
      active.push(gp);
      const binds = bindsFor(gp);
      if (!binds) continue;
      for (const inp of inputs) if (srcActive(gp, binds[inp.key])) pressed.add(inp.key);
    }
    return { pressed, active };
  }

  /** A connected pad, or null. */
  function firstConnected() {
    for (const gp of pads()) if (gp) return gp;
    return null;
  }

  /** A connected pad with no usable binds (non-standard, unsaved), or null. */
  function firstUnmapped() {
    for (const gp of pads()) if (gp && !bindsFor(gp)) return gp;
    return null;
  }

  return {
    INPUTS: inputs,
    STANDARD_BINDS: standardBinds,
    loadMapping, saveMapping, removeMapping,
    bindsFor, srcActive,
    pollGamepads, pollPressed,
    firstConnected, firstUnmapped,
  };
}
