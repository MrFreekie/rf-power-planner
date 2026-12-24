// A content key for the parts of a scene that change radio paths and levels: the room and everything in it. Pure, no DOM.
// The trackers and the measurement comparison all need "has the surroundings changed?"; they share this one list so a new scene field is added in one place.
// The key is built once per scene object (the store makes a new object on every update), so several callers in one update cost one serialisation.

const memo = new WeakMap();

/** The surroundings of the links, in a fixed order. */
export const surroundingsOf = (s) => [s.environment, s.reflectors, s.stage, s.platforms, s.audience, s.crowds, s.ceiling, s.overheadPanels, s.noiseSources];

/** surroundingsKey(scene) -> string: equal keys mean equal surroundings. Memoised per scene object. */
export function surroundingsKey(scene) {
  if (!scene || typeof scene !== 'object') return '';
  let k = memo.get(scene);
  if (k === undefined) { k = JSON.stringify(surroundingsOf(scene)); memo.set(scene, k); }
  return k;
}
