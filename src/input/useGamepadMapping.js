// useGamepadMapping.js — the remap-walk STATE MACHINE, without any UI.
//
// Walking a pad is the same everywhere: prompt for one input, capture the first
// button/axis that moves, wait for the pad to settle, advance. What differs
// between the IDEs is only presentation — md/gba show a single prompt line,
// gametank shows a full bind grid with a live raw readout, skip and back. So
// the detection loop is shared here as a hook and each IDE keeps its own
// markup.
//
// Thresholds MUST match gamepad.js or what you bind is not what fires in-game.

import { useEffect, useRef, useState } from "react";
import { BUTTON_ON, AXIS_ON } from "./gamepad.js";

/** How far an axis must return toward rest before the next capture is armed. */
const SETTLE = 0.35;

const snapshot = (gp) => ({
  buttons: Array.from(gp.buttons, (b) => b.value),
  axes: Array.from(gp.axes),
});

/**
 * Drive a remap walk over `inputs`.
 *
 * @param {object} args
 * @param {Gamepad} args.gamepad          the pad being mapped
 * @param {Array<{key:string,label:string}>} args.inputs  inputs, in walk order
 * @param {() => void} [args.onClose]     Escape closes when provided
 * @param {boolean} [args.trackRaw]       also expose a live raw button/axis
 *   readout (gametank's mapper draws it; md/gba don't, and it re-renders every
 *   frame, so it is opt-in)
 * @returns {{
 *   step: number, settling: boolean, done: boolean,
 *   current: object|undefined, binds: object, raw: {buttons:number[],axes:number[]},
 *   finish: (save?: (m: object) => void) => object,
 *   restart: () => void, skip: () => void, back: () => void,
 * }}
 */
export function useGamepadMapping({ gamepad, inputs, onClose, trackRaw = false }) {
  const [step, setStep] = useState(0);
  const [settling, setSettling] = useState(false);
  const [raw, setRaw] = useState({ buttons: [], axes: [] });
  const bindsRef = useRef({});
  const restRef = useRef(null);
  const rafRef = useRef(0);
  // the walk loop reads the live step from a ref so it never restarts on a
  // state change (restarting would lose the rest-snapshot mid-capture)
  const stepRef = useRef(0);
  const settleRef = useRef(false);

  useEffect(() => {
    if (!onClose) return undefined;
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    const gpNow = () => (navigator.getGamepads ? navigator.getGamepads()[gamepad.index] : null);
    restRef.current = snapshot(gpNow() || gamepad);

    const isSettled = (gp) => {
      const rest = restRef.current;
      for (let i = 0; i < gp.buttons.length; i++) if (gp.buttons[i].value > BUTTON_ON) return false;
      for (let i = 0; i < gp.axes.length; i++) {
        if (Math.abs(gp.axes[i] - (rest.axes[i] ?? 0)) > SETTLE) return false;
      }
      return true;
    };
    const detect = (gp) => {
      const rest = restRef.current;
      for (let i = 0; i < gp.buttons.length; i++) {
        if ((rest.buttons[i] ?? 0) < BUTTON_ON && gp.buttons[i].value >= BUTTON_ON) {
          return { kind: "button", index: i };
        }
      }
      for (let i = 0; i < gp.axes.length; i++) {
        const d = gp.axes[i] - (rest.axes[i] ?? 0);
        if (Math.abs(d) > AXIS_ON) return { kind: "axis", index: i, dir: d > 0 ? 1 : -1 };
      }
      return null;
    };

    const loop = () => {
      const gp = gpNow();
      if (gp) {
        if (trackRaw) setRaw(snapshot(gp));
        if (stepRef.current < inputs.length) {
          if (settleRef.current) {
            if (isSettled(gp)) {
              settleRef.current = false;
              setSettling(false);
              restRef.current = snapshot(gp);
            }
          } else {
            const src = detect(gp);
            if (src) {
              bindsRef.current[inputs[stepRef.current].key] = src;
              stepRef.current += 1;
              settleRef.current = true;
              setStep(stepRef.current);
              setSettling(true);
              restRef.current = snapshot(gp);
            }
          }
        }
      }
      rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafRef.current);
  }, [gamepad, inputs, trackRaw]);

  const setStepBoth = (n) => { stepRef.current = n; setStep(n); };

  return {
    step,
    settling,
    done: step >= inputs.length,
    current: inputs[step],
    binds: bindsRef.current,
    raw,
    /** Build the mapping, optionally persist it, and hand it back. */
    finish(save) {
      const mapping = { id: gamepad.id, binds: { ...bindsRef.current } };
      save?.(mapping);
      return mapping;
    },
    restart() {
      bindsRef.current = {};
      settleRef.current = false;
      setSettling(false);
      setStepBoth(0);
    },
    skip() {
      settleRef.current = true;
      setSettling(true);
      setStepBoth(Math.min(inputs.length, stepRef.current + 1));
    },
    back() {
      const prev = Math.max(0, stepRef.current - 1);
      delete bindsRef.current[inputs[prev].key];
      settleRef.current = false;
      setSettling(false);
      setStepBoth(prev);
    },
  };
}
