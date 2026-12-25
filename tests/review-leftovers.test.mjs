// Smaller review fixes: actions that wrote scenes the check refuses, extra receivers in the frequency tools, walking and the position lock, tone sliders, undo key, compare A.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../js/store.js';
import { createDefaultScene, createDefaultLink, validateScene, SCENE_LIMITS } from '../js/model/scene.js';
import * as A from '../js/actions.js';
import * as AA from '../js/actionsAreas.js';
import { addReceiver, addTransmitter } from '../js/actionsRack.js';
import { syncPersonOffset } from '../js/view/peopleDraw.js';
import { workFromScene } from '../js/view/coordLab.js';
import { buildMap } from '../js/view/spectrumMap.js';
import { frequencyPlanRows } from '../js/model/plan-export.js';
import { startWalk, startMultiWalk, stopWalk, isWalking } from '../js/walk.js';
import { planWalkAll } from '../js/ui/walkall.js';
import { createToneState, resetToneOnLoad } from '../js/ui/toneState.js';
import { ownsUndo } from '../js/ui/undoKey.js';
import { mountCompare } from '../js/ui/compare.js';

const fresh = () => createStore(createDefaultScene());
const valid = (st, msg) => assert.deepEqual(validateScene(st.getScene()).errors || [], [], msg);
const NO_RAF = { raf: () => 1, caf: () => {} };

test('rack channels take the frequencies the frequency plan takes, up to 100 GHz', () => {
  for (const f of [600, 10000, 24000, 100000]) {
    const a = fresh(); addReceiver(a, { freqMHz: f }); valid(a, `receiver ${f}`);
    const b = fresh(); addTransmitter(b, { freqMHz: f }); valid(b, `transmitter ${f}`);
  }
  const c = fresh(); addTransmitter(c, { freqMHz: 100001 }); assert.equal(validateScene(c.getScene()).ok, false);
});

test('point-to-point obstacle heights stay inside what a scene may hold', () => {
  for (const v of [5000, 1000.5, -1e9]) {
    const st = fresh(), l = createDefaultLink('p2p'); st.update((d) => { d.links.push(l); });
    AA.setP2pField(st, l.id, 'obstacleHeightM', v); valid(st, `height ${v}`);
    assert.ok(st.getScene().links[1].p2p.obstacle.heightM <= SCENE_LIMITS.zM);
  }
});

test('intermod filters and bands keep an upper edge above the lower one at the top of the range', () => {
  for (const lo of [1e9, 100000, 99999.5, -5]) {
    const st = fresh(); A.setImdEnabled(st, true);
    AA.setImdFilter(st, 'filterBefore', { passLoMHz: lo }); valid(st, `filter from ${lo}`);
    AA.addImdBand(st, { loMHz: lo }); valid(st, `new band from ${lo}`);
    AA.addImdBand(st, {}); AA.updateImdBand(st, 1, { loMHz: lo }); valid(st, `band from ${lo}`);
  }
});

test('a pack dragged far from its person keeps a scene that loads', () => {
  const st = fresh(), pid = A.addPerson(st), link = st.getScene().links[0];
  A.assignMic(st, pid, link.id);
  st.update((d) => { d.links[0].tx.pos.x += 40; syncPersonOffset(d, d.links[0]); });
  valid(st); assert.equal(st.getScene().links[0].tx.pos.x, link.tx.pos.x + 40, 'the pack itself stays where it was dropped');
});

test('an extra receiver is one channel with its transmitter in the lab and on the spectrum map', () => {
  const st = fresh(), id = st.getScene().links[0].id, extra = A.addReceiverFor(st, id);
  assert.deepEqual(workFromScene(st.getScene()).map((w) => w.id), [id]);
  assert.deepEqual(buildMap({ scene: st.getScene() }).overlaps, []);
  const notes = Object.fromEntries(frequencyPlanRows(st.getScene()).map((r) => [r.id, r.notes]));
  assert.match(notes[extra], /Extra receiver for Mic 1/); assert.doesNotMatch(notes[id], /Extra receiver/);
  // two separate mics on one frequency still clash
  st.update((d) => { const l = createDefaultLink('mic'); l.freqMHz = d.links[0].freqMHz; d.links.push(l); });
  assert.ok(buildMap({ scene: st.getScene() }).overlaps.length > 0);
});

test('applying a plan keeps an extra receiver with its transmitter, also when the rack pairs by frequency', () => {
  const st = fresh(), id = st.getScene().links[0].id, extra = A.addReceiverFor(st, id);
  addReceiver(st, { freqMHz: 700 });
  assert.equal(st.getScene().rack.byFreq, true);
  assert.equal(AA.applyFrequencyPlan(st, [{ id, freqMHz: 610 }]), 1);
  const l = st.getScene().links.find((q) => q.id === extra);
  assert.equal(l.freqMHz, 610); assert.equal(l.txOf, id);
});

test('a position-locked item does not walk, and locking it ends the walk', () => {
  const st = fresh(), l = st.getScene().links[0];
  A.setLocked(st, l.tx.id, true);
  assert.equal(startWalk(st, l.id, NO_RAF), null); assert.equal(isWalking(), false);
  assert.equal(startMultiWalk(st, [{ linkId: l.id }], NO_RAF), null);
  assert.deepEqual(planWalkAll(st.getScene()).items.filter((i) => i.linkId), []);
  A.setLocked(st, l.tx.id, false);
  for (const go of [() => startWalk(st, l.id, NO_RAF), () => startMultiWalk(st, [{ linkId: l.id }], NO_RAF)]) {
    const w = go(); w.step(0.5); assert.ok(w.running);
    A.setLocked(st, l.tx.id, true); assert.equal(w.running, false);
    A.setLocked(st, l.tx.id, false);
  }
  stopWalk();
});

test('walk all leaves out a locked intermod transmitter and still moves the others', () => {
  const st = fresh(); A.setImdEnabled(st, true);
  const [a, b] = st.getScene().imd.transmitters; A.setLocked(st, a.id, true);
  const ids = planWalkAll(st.getScene()).items.map((i) => i.imdId).filter(Boolean);
  assert.ok(!ids.includes(a.id) && ids.includes(b.id));
  const w = startMultiWalk(st, [{ imdId: a.id }, { imdId: b.id }], NO_RAF);
  assert.deepEqual(w.items.map((i) => i.imdId), [b.id]); w.stop();
});

test('the tone sliders go back to their defaults when a scene is loaded, not on an edit', () => {
  const st = fresh(), tone = createToneState(), def = tone.get(), off = resetToneOnLoad(st, tone);
  tone.set({ tonePct: def.tonePct / 2 }); const moved = tone.get(); assert.notDeepEqual(moved, def);
  st.update((d) => { d.links[0].name = 'x'; }); assert.deepEqual(tone.get(), moved);
  st.setScene(createDefaultScene(), { resetHistory: false }); assert.deepEqual(tone.get(), def);
  off();
});

test('Ctrl+Z is left to fields that hold typed text only', () => {
  const inp = (type) => ({ tagName: 'INPUT', type });
  for (const t of ['text', 'number', 'search', 'date', '']) assert.equal(ownsUndo(inp(t)), true, t);
  for (const t of ['checkbox', 'radio', 'range', 'button', 'color']) assert.equal(ownsUndo(inp(t)), false, t);
  assert.equal(ownsUndo({ tagName: 'TEXTAREA' }), true); assert.equal(ownsUndo({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(ownsUndo({ tagName: 'SELECT' }), false); assert.equal(ownsUndo({ tagName: 'CANVAS' }), false); assert.equal(ownsUndo(null), false);
});

test('"Set A" compares the selected link, not always the first', () => {
  const made = [];
  class El { constructor(tag) { this.tag = tag; this.kids = []; this.ls = {}; this.dataset = {}; this.text = ''; made.push(this); }
    get textContent() { return this.text + this.kids.map((k) => k.textContent ?? '').join(' '); } set textContent(v) { this.text = String(v); this.kids = []; }
    append(...k) { this.kids.push(...k); } setAttribute() {} addEventListener(t, f) { this.ls[t] = f; } }
  const was = globalThis.document; globalThis.document = { createElement: (t) => new El(t) };
  try {
    const st = fresh(), far = createDefaultLink('mic'); far.name = 'Far mic'; far.freqMHz = 620; far.tx.pos = { x: 4, y: -200, z: 1.5 };
    st.update((d) => { d.links.push(far); });
    const root = new El('div'); mountCompare({ container: root, store: st });
    const press = () => made.find((e) => e.tag === 'button' && /^Set A/.test(e.text)).ls.click(), dist = () => root.textContent.match(/Distance\s+(\S+)/)[1];
    press(); const first = dist();
    st.select(far.tx.id); press(); const second = dist();
    assert.notEqual(first, second); assert.ok(parseFloat(second) > 100, second);
  } finally { if (was === undefined) delete globalThis.document; else globalThis.document = was; }
});
