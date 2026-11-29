// Every example that starts a walk moves the walker somewhere: a walk whose end point is its start does nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EXAMPLES, buildExample } from '../js/examples.js';

test('example walks have a real distance to cover', () => {
  for (const e of EXAMPLES) {
    const ex = buildExample(e.id);
    if (!ex.walk || !ex.walk.to || typeof ex.walk.to !== 'object') continue;
    const l = ex.scene.links[0], mobile = l.kind === 'iem' ? l.rx : l.tx, to = ex.walk.to;
    const d = Math.hypot((to.x ?? mobile.pos.x) - mobile.pos.x, (to.y ?? mobile.pos.y) - mobile.pos.y, (to.z ?? mobile.pos.z) - mobile.pos.z);
    assert.ok(d > 0.5, `${e.id}: walk covers ${d.toFixed(2)} m`);
  }
});
