// GamepadMapper.jsx — the prompt-style remap dialog.
//
// This is md's and gba's mapper, which were byte-identical apart from the input
// table they walked and one status string. gametank's mapper is a genuinely
// different presentation (bind grid + live raw readout + skip/back), so it
// stays local there and shares only useGamepadMapping.

import { useGamepadMapping } from "./useGamepadMapping.js";

/**
 * @param {object} props
 * @param {Gamepad} props.gamepad
 * @param {Array<{key:string,label:string}>} props.inputs  inputs, in walk order
 * @param {(mapping: object) => void} props.saveMapping    persistence (from createGamepad)
 * @param {(binds: object) => void} props.onDone
 * @param {() => void} props.onClose
 * @param {string} [props.doneLabel]  status line when the walk completes
 */
export function GamepadMapper({ gamepad, inputs, saveMapping, onDone, onClose, doneLabel }) {
  const walk = useGamepadMapping({ gamepad, inputs, onClose });
  const { step, settling, done, current } = walk;

  const finish = () => {
    const mapping = walk.finish(saveMapping);
    onDone(mapping.binds);
  };

  return (
    <div className="modal-back" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="mapper-box">
        <div className="mapper-head">
          <span className="newproj-title">Map controller</span>
          <button className="newproj-close" onClick={onClose} aria-label="close">×</button>
        </div>
        <p className="mapper-id">{gamepad.id}</p>
        {!done ? (
          <div className="mapper-prompt">
            {settling
              ? <span className="dim">release…</span>
              : <>press the button for <b className="mapper-input">{current.label}</b></>}
            <div className="mapper-progress">{step} / {inputs.length}</div>
          </div>
        ) : (
          <div className="mapper-prompt">
            <span className="ok-text">{doneLabel || "all inputs mapped"} ✓</span>
          </div>
        )}
        <div className="mapper-actions">
          {done && <button className="newproj-clone" onClick={finish}>Save mapping</button>}
          <button onClick={walk.restart}>restart</button>
        </div>
      </div>
    </div>
  );
}

export default GamepadMapper;
