// input/ — Gamepad API polling, per-controller remapping, and the remap UI.
//
// Each IDE supplies its own INPUT TABLE (which console inputs exist, which
// RetroPad id each sends) and its storage prefix; the polling, persistence,
// and detection logic are shared.

export { createGamepad, BUTTON_ON, AXIS_ON } from "./gamepad.js";
export { useGamepadMapping } from "./useGamepadMapping.js";
export { GamepadMapper, default as default } from "./GamepadMapper.jsx";
