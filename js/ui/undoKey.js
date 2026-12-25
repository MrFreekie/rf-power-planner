// Which focused controls keep Ctrl+Z for themselves: only those holding typed text, where the browser undoes the typing. Pure (reads tagName and type).
const NO_TEXT = new Set(['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'color', 'file', 'image']);

/** True when Ctrl+Z belongs to the focused element, false when it should undo the last scene edit. */
export function ownsUndo(t) {
  if (!t) return false;
  const tag = String(t.tagName || '').toUpperCase();
  if (tag === 'INPUT') return !NO_TEXT.has(String(t.type || 'text').toLowerCase());
  return tag === 'TEXTAREA' || !!t.isContentEditable;
}
