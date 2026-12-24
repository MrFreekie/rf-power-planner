// Review fixes: inspector fields that wrote values the scene check refuses, undo steps, stale trackers and caches, battery buttons, service worker.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { sep } from 'node:path';
import { createStore } from '../js/store.js';
import { createDefaultScene, createDefaultLink, validateScene, serialize, deserialize } from '../js/model/scene.js';
import { solveLink } from '../js/model/rf.js';
import { buildExample, EXAMPLES } from '../js/examples.js';
import { addReceiverFor, addLink, addReflector, setImdEnabled, setInterferer, setModulation, setPath } from '../js/actions.js';
import { setImdFilter, addImdBand } from '../js/actionsAreas.js';
import { createSquelchTracker } from '../js/squelchTracker.js';
import { createDigitalTracker } from '../js/digitalTracker.js';
import { createTelemetryTracker } from '../js/telemetryTracker.js';
import { createRxTracker, otherCarriersAt } from '../js/rxTracker.js';
import { createImdTracker } from '../js/imdTracker.js';
import { createHistory } from '../js/history.js';
import { startWalk, stopWalk } from '../js/walk.js';
import { cleanName } from '../js/ui/nameInput.js';
import { applyToScene } from '../js/ui/coordination.js';
import { measureSignature } from '../js/ui/measureUi.js';
import { mountInspector } from '../js/ui/inspector.js';
import { getLinkDock, getVenueDock } from '../js/ui/linkDock.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const reloads = (scene) => { deserialize(serialize(scene)); return true; }; // throws when a reload would refuse the scene
const TELEMETRY = EXAMPLES.map((e) => buildExample(e.id).scene.links[0]).find((l) => l && l.telemetry && l.telemetry.enabled).telemetry;

// ---- just enough DOM to mount the inspector --------------------------------------------------------------------------------
class FakeNode {
  constructor(tag = '', text = '') { Object.assign(this, { tagName: tag.toUpperCase(), childNodes: [], parentNode: null, dataset: {}, attrs: {}, on: {}, style: {}, className: '', hidden: false, value: '', own: text }); this.classList = { add() {}, remove() {}, contains: () => false }; }
  append(...list) { for (let n of list) { if (!(n instanceof FakeNode)) n = new FakeNode('', String(n)); if (n.fragment) { this.append(...n.childNodes.slice()); continue; } n.remove(); n.parentNode = this; this.childNodes.push(n); } }
  prepend(n) { n.remove(); n.parentNode = this; this.childNodes.unshift(n); }
  remove() { const p = this.parentNode; if (p) { p.childNodes.splice(p.childNodes.indexOf(this), 1); this.parentNode = null; } }
  replaceChildren(...n) { this.textContent = ''; this.append(...n); }
  get children() { return this.childNodes.filter((n) => n.tagName); }
  get textContent() { return this.own + this.childNodes.map((n) => n.textContent).join(''); }
  set textContent(v) { for (const n of this.childNodes) n.parentNode = null; this.childNodes = []; this.own = String(v ?? ''); }
  all(out = []) { for (const n of this.children) { out.push(n); n.all(out); } return out; }
  querySelectorAll() { return this.all().filter((n) => n.dataset.fkey); }
  querySelector(sel) { return this.all().find((n) => n.className === sel.slice(1)) || null; }
  contains(n) { while (n && n !== this) n = n.parentNode; return !!n; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(t, f) { (this.on[t] ||= []).push(f); }
  fire(t) { for (const f of this.on[t] || []) f({ target: this, currentTarget: this }); }
  focus() { document.activeElement = this; this.fire('focus'); }
}
globalThis.window = globalThis;
globalThis.document = {
  body: new FakeNode('body'), activeElement: null, addEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
  createElement: (t) => new FakeNode(t), createTextNode: (t) => new FakeNode('', t), createDocumentFragment: () => Object.assign(new FakeNode(), { fragment: true }),
};
function inspect(store) {
  document.activeElement = document.body;
  const ins = mountInspector({ container: new FakeNode('div'), store });
  const field = (key) => [getLinkDock(), getVenueDock()].flatMap((m) => Object.values(m || {})).flatMap((d) => d.all()).find((n) => n.dataset.fkey === key);
  const type = (key, ...values) => { const f = field(key); assert.ok(f, `field ${key}`); f.focus(); for (const v of values) { f.value = String(v); f.fire('input'); } f.fire('change'); document.activeElement = document.body; };
  return { field, type, destroy: () => ins.destroy() };
}
/** Undo steps used by `fn`. */
function steps(store, fn) { while (store.canUndo()) store.undo(); fn(); let n = 0; while (store.canUndo()) { store.undo(); n++; } return n; }

// ---- fields that accepted values the scene check refuses ----------------------------------------------------------------------
test('a long reflector name is the same after a reload', () => {
  const st = createStore(createDefaultScene()); st.select(addReflector(st));
  const ui = inspect(st);
  ui.type('refl-name', 'x'.repeat(60));
  const { name } = st.getScene().reflectors.at(-1);
  assert.equal(name, 'x'.repeat(40)); assert.deepEqual(validateScene(st.getScene()).errors, []);
  assert.equal(deserialize(serialize(st.getScene())).reflectors.at(-1).name, name); ui.destroy();
});
test('cleanName drops every character the scene check refuses', () => {
  assert.equal(cleanName('a\u0085b\u2028c\u2029d\u009fe'), 'abcde');
  const st = createStore(createDefaultScene()), id = addReflector(st);
  st.update((d) => { d.reflectors.find((r) => r.id === id).name = cleanName('Back\u2028wall'); });
  assert.deepEqual(validateScene(st.getScene()).errors, []);
});
test('the highest value of the obstacle, intermod filter and other-band fields still loads', () => {
  const p = createDefaultScene(); p.links = [createDefaultLink('p2p')]; p.links[0].p2p = { ...(p.links[0].p2p || {}), obstacle: { distanceM: 10, heightM: 5 } };
  const sp = createStore(p), a = inspect(sp);
  a.type('p2p-oh', 1e9); assert.ok(reloads(sp.getScene())); a.destroy();
  const si = createStore(createDefaultScene()); setImdEnabled(si, true); setImdFilter(si, 'filterBefore', {}); setImdFilter(si, 'filterAfter', {}); addImdBand(si);
  const b = inspect(si);
  for (const k of ['imd-filterBefore-lo', 'imd-filterAfter-lo', 'imd-band0-lo']) { b.type(k, 1e9); assert.deepEqual(validateScene(si.getScene()).errors, [], k); }
  b.destroy();
});

// ---- undo --------------------------------------------------------------------------------------------------------------------
test('typing one number is one undo step in the stray carrier, combiner and PIM fields', () => {
  const st = createStore(createDefaultScene());
  setInterferer(st, st.getScene().links[0].id, { enabled: true }); setImdEnabled(st, true);
  st.update((d) => { d.imd.combiner.type = 'hybrid'; d.imd.pim.preset = 'good'; });
  const start = createStore(st.getScene()), ui = inspect(start);
  for (const [k, ...v] of [['ifr-level', -20, -21], ['ifr-off', 1, 12, 120], ['imd-iso', 1, 13], ['imd-closs', 1, 12], ['imd-pimdbc', -100, -101]]) assert.equal(steps(start, () => ui.type(k, ...v)), 1, k);
  ui.destroy();
});
test('choosing a nonlinear stage preset is one undo step', () => {
  const s = createDefaultScene(), st0 = createStore(s); setImdEnabled(st0, true); st0.update((d) => { d.imd.iip4Dbm = 77; d.imd.iip2Dbm = 1; });
  const st = createStore(st0.getScene()), ui = inspect(st), f = ui.field('imd-iip2p');
  const id = f.all().map((o) => o.value).find((v) => v !== 'custom');
  assert.equal(steps(st, () => { f.value = id; f.fire('change'); }), 1);
  assert.equal(st.getScene().imd.iip4Dbm, 77); ui.destroy();
});
test('two separate walks are two undo steps', () => {
  const st = createStore(createDefaultScene()), id = st.getScene().links[0].id, o = { raf: () => 1, caf() {} };
  const walk = () => { const w = startWalk(st, id, o); w.step(1); w.step(1); stopWalk(); };
  assert.equal(steps(st, () => { walk(); walk(); }), 2);
});

// ---- coordination --------------------------------------------------------------------------------------------------------------
test('applying a frequency plan keeps an extra receiver on its microphone and spends no frequency on it', () => {
  const st = createStore(createDefaultScene()), a = st.getScene().links[0].id, extra = addReceiverFor(st, a), b = addLink(st, 'mic');
  let res; st.update((d) => { res = applyToScene(d, { frequencies: [610, 620, 630].map((f, i) => ({ id: `m${i}`, kind: 'mic', name: `M${i + 1}`, freqMHz: f })) }); });
  const l = (id) => st.getScene().links.find((x) => x.id === id);
  assert.equal(l(a).freqMHz, 610); assert.equal(l(b).freqMHz, 620);
  assert.equal(l(extra).freqMHz, 610); assert.equal(l(extra).txOf, a);
  assert.deepEqual([res.applied.length, res.unassigned.length], [2, 1]);
});

// ---- trackers ------------------------------------------------------------------------------------------------------------------
test('an unchanged digital link does not notify on every refresh', () => {
  const s = createDefaultScene(), st = createStore(s); setModulation(st, s.links[0].id, { type: 'digital' });
  let t = 0, n = 0; const sq = createSquelchTracker(), d = createDigitalTracker({ now: () => t });
  d.install(sq, { start: false }); sq.attach(st); sq.subscribe(() => n++);
  for (let i = 0; i < 5; i++) { t += 100; sq.refresh(); }
  assert.equal(n, 0);
});
test('loading a scene starts its battery, squelch and receiver state afresh', () => {
  const s = createDefaultScene(); s.links[0].telemetry = structuredClone(TELEMETRY); s.links[0].telemetry.battery.running = true;
  const id = s.links[0].id, st = createStore(s), sq = createSquelchTracker(), tel = createTelemetryTracker({ now: () => 0 });
  tel.install(sq, st, { start: false }); createRxTracker({ now: () => 0 }).install(sq); sq.attach(st);
  const full = tel.get(id).battery.socFrac;
  for (let i = 0; i < 50; i++) tel.tick(60);
  assert.ok(tel.get(id).battery.socFrac < full);
  st.setScene(structuredClone(s));
  assert.equal(tel.get(id).battery.socFrac, full);
  // a level inside the hysteresis band: a freshly opened scene is closed, whatever the scene before it did
  const level = sq.get(id).levelDbm, open = structuredClone(s), band = structuredClone(s);
  open.links[0].rx.squelch = { enabled: true, thresholdDbm: level - 20, hysteresisDb: 6 };
  band.links[0].rx.squelch = { enabled: true, thresholdDbm: level + 3, hysteresisDb: 6 };
  st.setScene(open); assert.equal(sq.get(id).open, true);
  st.setScene(band);
  const fresh = createSquelchTracker(); fresh.attach(createStore(band));
  assert.equal(sq.get(id).open, fresh.get(id).open);
});
test('history marks an antenna switch only when the count goes up', () => {
  const h = createHistory({ now: () => 0 }), scene = createDefaultScene(), id = scene.links[0].id, st = { getScene: () => scene };
  const at = (switchCount) => { h.sampleOnce(st, { get: () => ({ open: true, levelDbm: -50, rx: { overload: { level: 'ok' }, diversity: { switchCount, active: 'A', aDbm: -50, bDbm: -60 } } }) }, 0); return h.get(id).at(-1).switched; };
  assert.deepEqual([at(4), at(5), at(0), at(1)], [false, true, false, true]);
});
test('changing the propagation settings refreshes the other-carrier levels and the intermod view', () => {
  const st = createStore(createDefaultScene()); setImdEnabled(st, true);
  const link = () => st.getScene().links[0], levels = () => otherCarriersAt(st.getScene(), link()).slice();
  const before = levels();
  let run = null; const im = createImdTracker({ setTimeoutFn: (f) => { run = f; return 1; }, clearTimeoutFn() {} });
  im.install(st); run(); run = null;
  const spec = JSON.stringify(im.get().spectrum);
  setPath(st, 'environment.fadeMarginDb', (st.getScene().environment.fadeMarginDb || 0) + 12);
  const probe = { id: 'x', kind: 'mic', freqMHz: 600, tx: link().tx, rx: link().rx, chain: link().chain };
  const s0 = structuredClone(st.getScene()); s0.environment.fadeMarginDb -= 12;
  assert.notEqual(solveLink(s0, probe).inputPowerDbm, solveLink(st.getScene(), probe).inputPowerDbm, 'the setting does change levels');
  assert.notDeepEqual(levels(), before);
  assert.ok(run, 'the intermod view recomputes'); run();
  assert.notEqual(JSON.stringify(im.get().spectrum), spec);
});
test('the measurement comparison notices a crowd, a platform and a ceiling', () => {
  const s = createDefaultScene(), sig = measureSignature(s);
  for (const patch of [{ crowds: [{ id: 'c' }] }, { platforms: [{ id: 'p' }] }, { ceiling: { heightM: 5 } }, { overheadPanels: [{ id: 'o' }] }, { stage: { ...s.stage, heightM: 2 } }]) assert.notEqual(measureSignature({ ...s, ...patch }), sig, Object.keys(patch)[0]);
});

// ---- app wiring: the handlers are run from the source, since app.js needs a whole page -------------------------------------------
const between = (a, b) => { const src = read('js/app.js'), i = src.indexOf(a), j = src.indexOf(b, i); assert.ok(i >= 0 && j > i); return src.slice(i, j); };
test('the battery buttons act on the selected link', async () => {
  const s = createDefaultScene(), b = createDefaultLink('mic'); s.links.push(b);
  for (const l of s.links) { l.telemetry = structuredClone(TELEMETRY); l.telemetry.battery.running = false; l.telemetry.battery.timeScale = 1; }
  const st = createStore(s), els = {}, $ = (id) => (els[id] ||= new FakeNode('button')), actions = await import('../js/actions.js');
  const names = [...between('import { setUnits', '} from').matchAll(/\w+/g)].map((m) => m[0]).filter((n) => n in actions);
  const code = between("$('btn-batt').addEventListener", '// Reset to the default scene');
  new Function('$', 'store', 'activeLink', 'telemetry', ...names, code)($, st, () => st.getScene().links[1], { reset() {} }, ...names.map((n) => actions[n]));
  const bat = (i) => st.getScene().links[i].telemetry.battery;
  $('btn-batt').fire('click'); assert.deepEqual([bat(0).running, bat(1).running], [false, true]);
  $('batt-scale').value = '60'; $('batt-scale').fire('change'); assert.deepEqual([bat(0).timeScale, bat(1).timeScale], [1, 60]);
  $('btn-batt-reset').fire('click'); assert.equal(bat(1).running, false);
});
test('opening a shared scene hides the note of the example before it', async () => {
  let load; const els = {}, $ = (id) => (els[id] ||= { hidden: false }), st = createStore(createDefaultScene()), next = createDefaultScene();
  const code = between('async function handleHash()', 'function reportResults()') + '\nreturn handleHash;';
  const run = new Function('$', 'store', 'parseHash', 'location', 'browserHistory', 'decodeScene', 'askToLoad', 'stopWalk', 'history', 'showStatus', 'showError', 'renderWalk', 'EXAMPLES', code)(
    $, st, () => ({ kind: 'scene', token: 't' }), {}, { replaceState() {} }, async () => ({ ok: true, scene: next }), (_t, f) => { load = f; }, () => {}, { clear() {} }, () => {}, () => {}, () => {}, []);
  $('example-note'); await run(); load();
  assert.equal(st.getScene(), next); assert.equal(els['example-note'].hidden, true);
});

// ---- service worker and dev server -----------------------------------------------------------------------------------------------
function worker(source, { cached, network }) {
  const on = {}, cache = { match: async () => cached, put: async () => {}, add: async () => {} };
  vm.runInNewContext(source, { self: { addEventListener: (t, f) => { on[t] = f; }, location: { origin: 'http://localhost' } }, caches: { open: async () => cache }, URL, fetch: network });
  return () => new Promise((res, rej) => on.fetch({ request: { url: 'http://localhost/js/app.js', method: 'GET', mode: 'cors' }, respondWith: (p) => p.then(res, rej) }));
}
test('an unstamped (local) service worker serves the edited file, and the cached one only when offline', async () => {
  const src = read('sw.js'), fresh = { ok: true, body: 'new', clone: () => ({}) }, old = { body: 'old' };
  assert.equal((await worker(src, { cached: old, network: async () => fresh })()).body, 'new');
  assert.equal((await worker(src, { cached: old, network: async () => { throw new Error('offline'); } })()).body, 'old');
  const stamped = src.replace('const BUILD = null;', 'const BUILD = "1";');
  assert.equal((await worker(stamped, { cached: old, network: async () => fresh })()).body, 'old', 'a deployed worker stays cache first');
});
test('the dev server refuses the folder that goes with each refused document', async () => {
  const { isDenied } = await import('../scripts/serve.mjs');
  const files = [...read('scripts/serve.mjs').matchAll(/'docs\/([\w-]+)\.md'/g)].map((m) => m[1]);
  assert.ok(files.length);
  for (const f of files) assert.equal(isDenied(`${sep}docs${sep}${f}${sep}part.md`), true);
  assert.equal(isDenied(`${sep}docs${sep}PHYSICS.md`), false);
});
