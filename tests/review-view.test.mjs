// Plan, side, meter, timeline and overlay drawing: hit-testing against what is drawn, second antenna framing, label overlap, stale state.
import test from 'node:test';
import assert from 'node:assert/strict';

// ---- minimal DOM: enough to mount the canvas views, with animation frames run by hand -----------------------------------------------
let frames = [];
const flush = () => { const f = frames; frames = []; for (const fn of f) fn(performance.now()); };
function fakeCtx() {
  const calls = [];
  return new Proxy({ calls }, {
    get(t, k) {
      if (k in t) return t[k];
      if (k === 'measureText') return (s) => ({ width: String(s).length * 6 });
      if (k === 'createImageData') return (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
      return (...a) => { calls.push([k, ...a, { fill: t.fillStyle, stroke: t.strokeStyle }]); };
    },
    set(t, k, v) { t[k] = v; return true; },
  });
}
class El {
  constructor(tag = 'div', w = 800, h = 600) { Object.assign(this, { tag, w, h, kids: [], ls: {}, style: {}, dataset: {}, attrs: {}, classList: { add() {}, remove() {}, toggle() {} }, hidden: false, className: '', text: '', width: 0, height: 0 }); }
  get textContent() { return this.text + this.kids.map((k) => k.textContent ?? '').join(''); }
  set textContent(v) { this.text = String(v); this.kids = []; }
  set innerHTML(v) { this.kids = []; this.sub = {}; }
  querySelector(s) { this.sub = this.sub || {}; if (!this.sub[s]) { this.sub[s] = new El(s); this.kids.push(this.sub[s]); } return this.sub[s]; }
  append(...k) { this.kids.push(...k); }
  setAttribute(k, v) { this.attrs[k] = v; } getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(t, f) { (this.ls[t] = this.ls[t] || []).push(f); }
  removeEventListener(t, f) { this.ls[t] = (this.ls[t] || []).filter((q) => q !== f); }
  fire(t, e = {}) { for (const f of [...(this.ls[t] || [])]) f({ target: this, preventDefault() {}, stopImmediatePropagation() {}, pointerId: 1, pointerType: 'mouse', button: 0, ...e }); }
  getBoundingClientRect() { return { left: 0, top: 0, width: this.w, height: this.h }; }
  getContext() { return this.ctx || (this.ctx = fakeCtx()); }
  removeAttribute(k) { delete this.attrs[k]; } prepend(...k) { this.kids.unshift(...k); } insertBefore(k) { this.kids.unshift(k); }
  focus() {} remove() {} closest() { return null; }
  all(p) { return [...(p(this) ? [this] : []), ...this.kids.flatMap((k) => (k.all ? k.all(p) : []))]; }
}
const evt = () => { const e = new El(); return { addEventListener: e.addEventListener.bind(e), removeEventListener: e.removeEventListener.bind(e), fire: e.fire.bind(e) }; };
globalThis.window = Object.assign(evt(), { devicePixelRatio: 1, dispatchEvent() {}, __RF_TEST__: true });
globalThis.document = Object.assign(evt(), { hidden: false, readyState: 'complete', documentElement: new El(), body: new El(), getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], createElement: (t) => new El(t), createTextNode: (t) => { const e = new El('#text'); e.text = t; return e; } });
globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
globalThis.requestAnimationFrame = (f) => { frames.push(f); return frames.length; };
globalThis.cancelAnimationFrame = () => {};

const { createStore } = await import('../js/store.js');
const { createDefaultScene } = await import('../js/model/scene.js');
const { createPlanView } = await import('../js/view/plan.js');
const { createSideView } = await import('../js/view/side.js');
const { createRipples } = await import('../js/view/ripples.js');
const { fresnelView } = await import('../js/view/fresnelDraw.js');
const { getLinkFocus } = await import('../js/view/linkFocus.js');
const { peakHold, mountMeters, RF_RANGE } = await import('../js/view/meters.js');
const { rfRange } = await import('../js/view/timeline.js');
const { planExtent } = await import('../js/view/planExtent.js');
const { drawWallNoise, wallNoiseCells } = await import('../js/view/wallNoiseDraw.js');
const { drawBranches } = await import('../js/view/planOverlay.js');
const { createViewport } = await import('../js/view/viewport.js');
const { mountCoverage } = await import('../js/view/coverage.js');
const { rxState } = await import('../js/rxTracker.js');
const { coverage } = await import('../js/coverageTracker.js');
const { suggestFix } = await import('../js/model/coverage.js');
const { createPerson, offsetFromPack } = await import('../js/model/people.js');
const actions = await import('../js/actions.js');

const th = { paper: '#ffffff', paper2: '#eeeeee', ink: '#000000', inkSoft: '#555555', inkRgb: '0,0,0', grid: '#dddddd', blue: '#0000ff', fail: '#ff0000', pass: '#00aa00', marginal: '#ffaa00', warnText: '#aa6600', font: 'sans-serif' };
const settle = async () => { await Promise.resolve(); await Promise.resolve(); flush(); };
async function mount(make, edit) {
  const store = createStore(createDefaultScene());
  if (edit) store.update((s) => { edit(s); });
  const canvas = new El('canvas'), view = make(canvas, store);
  await settle();
  return { store, canvas, view, redraw() { canvas.ctx.calls.length = 0; view.invalidate(); flush(); return canvas.ctx.calls; } };
}
const mic = (s) => s.links.find((l) => l.kind === 'mic');
/** One person standing at the first mic transmitter and carrying it. */
function carry(store) {
  store.update((s) => {
    const l = mic(s), person = createPerson({ name: 'Sam', pos: { x: l.tx.pos.x, y: l.tx.pos.y }, micLinkId: l.id });
    person.micOffset = offsetFromPack(person, l.tx.pos); s.people = [person];
  });
  return store.getScene().people[0].id;
}

// ---- plan ----------------------------------------------------------------------------------------------------------------------------
test('moving a carried pack with the arrow keys keeps its new place when the person moves, as a drag does', async () => {
  const p = await mount(createPlanView);
  const personId = carry(p.store);
  const person = () => p.store.getScene().people.find((q) => q.id === personId);
  p.store.select(mic(p.store.getScene()).tx.id);
  p.canvas.fire('keydown', { key: 'ArrowRight', shiftKey: true });
  const gap = () => mic(p.store.getScene()).tx.pos.x - person().pos.x, before = gap();
  actions.movePerson(p.store, personId, { x: person().pos.x + 1, y: person().pos.y });
  assert.ok(Math.abs(gap() - before) < 0.011, `pack kept its offset: ${before} then ${gap()}`);
  p.view.destroy();
});

test('changing a carried pack height in the side view is kept when the person moves', async () => {
  const p = await mount(createSideView);
  carry(p.store); const person = p.store.getScene().people[0];
  p.store.select(mic(p.store.getScene()).tx.id);
  p.canvas.fire('keydown', { key: 'ArrowUp', shiftKey: true });
  const z = mic(p.store.getScene()).tx.pos.z;
  actions.movePerson(p.store, person.id, { x: person.pos.x + 1, y: person.pos.y });
  assert.equal(mic(p.store.getScene()).tx.pos.z, z);
  p.view.destroy();
});

test('the link highlight ends when the pointer leaves the plan', async () => {
  const p = await mount(createPlanView); flush();
  const hd = p.canvas.__handles.find((h) => h.kind === 'tx');
  p.canvas.fire('pointermove', { clientX: hd.sx, clientY: hd.sy });
  assert.ok(getLinkFocus(), 'hovering an end lights its link');
  p.canvas.fire('pointerleave', { clientX: -5, clientY: 5 });
  assert.equal(getLinkFocus(), null);
  p.view.destroy();
});

test('a press on stacked platforms picks the one drawn on top', async () => {
  const box = (id, topM, x, w) => ({ id, name: id, x, y: 1, width: w, depth: w, topM, rotationDeg: 0 });
  const p = await mount(createPlanView, (s) => { s.links = []; s.people = []; s.reflectors = []; s.platforms = [box('low', 0.3, 1, 6), box('high', 0.9, 2, 3)]; });
  const c = p.view.viewport.worldToScreen(3.1, 2.1);
  p.canvas.fire('pointerdown', { clientX: c.x, clientY: c.y });
  assert.equal(p.store.getSelection(), 'high');
  p.canvas.fire('pointerup', { clientX: c.x, clientY: c.y }); p.view.destroy();
});

test('dragging a wall body into the placement limit keeps its length', async () => {
  const p = await mount(createPlanView, (s) => { s.links = []; s.people = []; s.platforms = []; s.reflectors = [{ ...s.reflectors[0] ?? { id: 'w', name: 'Wall', material: 'concrete', zMin: 0, zMax: 3 }, p1: { x: 2, y: 2 }, p2: { x: 8, y: 2 } }]; });
  const at = p.view.viewport.worldToScreen(4, 2), to = p.view.viewport.worldToScreen(500, 2);
  p.canvas.fire('pointerdown', { clientX: at.x, clientY: at.y });
  p.canvas.fire('pointermove', { clientX: to.x, clientY: to.y });
  const r = p.store.getScene().reflectors[0];
  assert.ok(r.p1.x > 100); assert.ok(Math.abs(r.p2.x - r.p1.x - 6) < 0.02, `length ${r.p2.x - r.p1.x}`);
  p.canvas.fire('pointerup', {}); p.view.destroy();
});

test('Fresnel text in the plan is clear of the elevation legend, and an empty plan has no zone', async () => {
  fresnelView.set(true);
  const p = await mount(createPlanView, (s) => { s.stage.heightM = 1; });
  const calls = p.redraw(), txt = (re) => calls.filter((c) => c[0] === 'fillText' && re.test(c[1]));
  const box = calls.filter((c) => c[0] === 'fillRect')[calls.filter((c) => c[0] === 'fillRect').findIndex((c, i, a) => a[i + 1] && c[2] === 8 && c[1] > 500)];
  assert.ok(box, 'legend box'); const fr = txt(/^Fresnel /);
  assert.ok(fr.length > 0);
  for (const t of fr) assert.ok(t[3] - 11 >= box[2] + box[4], `text at ${t[3]}, legend ends ${box[2] + box[4]}`);
  p.store.update((s) => { s.links = []; s.people = []; });
  assert.equal(p.redraw().filter((c) => c[0] === 'fillText' && /^Fresnel /.test(c[1])).length, 0);
  fresnelView.set(false); p.view.destroy();
});

test('the fitted plan includes overhead panels, people, noise sources and unwired rack antennas', () => {
  const base = { stage: { width: 12, depth: 8 }, links: [] };
  assert.ok(planExtent({ ...base, overheadPanels: [{ x: 20, y: 2, width: 5, depth: 2 }] }).x1 >= 25);
  assert.ok(planExtent({ ...base, people: [{ id: 'p', pos: { x: 3, y: 30 } }] }).y1 >= 30);
  assert.ok(planExtent({ ...base, noiseSources: [{ id: 'n', pos: { x: -20, y: 3 } }] }).x0 <= -20);
  assert.ok(planExtent({ ...base, rack: { antennas: [{ id: 'a', pos: { x: 40, y: 3 } }] } }).x1 >= 40);
});

test('wall noise cells are painted where they were computed', () => {
  const scene = { reflectors: [{ id: 'w', p1: { x: 2, y: 1 }, p2: { x: 6, y: 1 }, zMin: 0, zMax: 3, noise: { preset: 'noisy' } }] };
  const link = { freqMHz: 600, rx: { pos: { x: 4, y: 4, z: 1.5 } } }, result = { wallNoise: { floorBeforeDbm: -130, bandwidthKHz: 120 } };
  const vp = createViewport({ pxPerM: 40, origin: { x: 0, y: 0 } }), g = fakeCtx();
  const cellM = 14 / 40, cells = wallNoiseCells(scene, link, result, { x0: 0, y0: 0, x1: 10, y1: 8 }, cellM);
  assert.ok(cells.length > 0);
  drawWallNoise(g, th, vp, scene, link, result, 400, 320);
  const first = g.calls.find((c) => c[0] === 'fillRect'), want = vp.worldToScreen(cells[0].x, cells[0].y);
  assert.ok(Math.abs(first[1] - want.x) < 1e-6 && Math.abs(first[2] - want.y) < 1e-6, `drawn at ${first[2]}, computed at ${want.y}`);
});

test('branch antenna numbers are not buried under a halo of their own colour', () => {
  const g = fakeCtx(), b = (id, x) => ({ id, pos: { x, y: 2, z: 2 }, chain: [], antenna: { type: 'paddle', orientation: { az: 0, el: 0 } } });
  drawBranches(g, th, createViewport(), { id: 'l', freqMHz: 600, branches: [b('a', 1), b('b', 5)] }, []);
  assert.equal(g.calls.filter((c) => c[0] === 'fillText' && /^[12]$/.test(c[1])).length, 2);
  assert.equal(g.calls.filter((c) => c[0] === 'strokeText' && /^[12]$/.test(c[1]) && c.at(-1).stroke === th.paper).length, 0);
});

// ---- side ----------------------------------------------------------------------------------------------------------------------------
test('the fitted side view keeps receive antenna B on the canvas', async () => {
  for (const [name, dx, z] of [['high', 0, 7], ['beyond the transmitter', 1, 2], ['behind antenna A', -1, 2]]) {
    const p = await mount(createSideView, (s) => {
      const l = mic(s); s.links = [l]; s.people = []; s.platforms = []; s.reflectors = []; delete s.rack;
      l.rx.pos = { x: 2, y: 4, z: 2 }; l.tx.pos = { x: 6, y: 4, z: 1.5 };
      l.rx.diversity.enabled = true; l.rx.diversity.antennaB.pos = { x: 2 + dx * 9, y: 4, z };
    });
    flush();
    const b = p.canvas.__handles.find((h) => h.kind === 'rxB');
    assert.ok(b, 'antenna B is drawn');
    assert.ok(b.sx > 0 && b.sx < 800 && b.sy > 0 && b.sy < 600, `${name}: B at ${b.sx.toFixed(0)}, ${b.sy.toFixed(0)}`);
    p.view.destroy();
  }
});

test('pressing antenna B enables the tilt reset button for B even when its receiver was already selected', async () => {
  const btn = new El('button'), byId = document.getElementById;
  document.getElementById = (id) => (id === 'btn-side-tilt-reset' ? btn : null);
  const p = await mount(createSideView, (s) => {
    const l = mic(s); s.links = [l]; s.people = []; delete s.rack;
    l.rx.antenna = { type: 'yagi', gainDbi: 9, polarisation: 'vertical', orientation: { az: 0, el: 0 } }; l.rx.pos = { x: 2, y: 4, z: 2 }; l.tx.pos = { x: 6, y: 4, z: 1.5 };
    l.rx.diversity.enabled = true; l.rx.diversity.antennaB = { ...l.rx.diversity.antennaB, pos: { x: 4, y: 4, z: 3 }, orientation: null, antenna: { ...structuredClone(l.rx.antenna), tiltDeg: 20, orientation: { az: 0, el: 20 } } };
  });
  p.store.select(mic(p.store.getScene()).rx.id); flush();
  assert.equal(btn.disabled, true, 'antenna A is level');
  actions.setAntennaPitch(p.store, mic(p.store.getScene()).id, 'antennaB', 20); flush();
  const b = p.canvas.__handles.find((h) => h.kind === 'rxB');
  p.canvas.fire('pointerdown', { clientX: b.sx, clientY: b.sy }); p.canvas.fire('pointerup', {});
  assert.equal(btn.disabled, false);
  p.view.destroy(); document.getElementById = byId;
});

test('the floor bounce angle counts the height of what the transmitter stands on', async () => {
  const p = await mount(createSideView, (s) => {
    const l = mic(s); s.links = [l]; s.people = []; s.reflectors = []; delete s.rack; s.stage.heightM = 0;
    l.tx.pos = { x: 1, y: 1, z: 1.5 }; l.rx.pos = { x: 11, y: 1, z: 1.5 };
    s.platforms = [{ id: 'r', name: 'Riser', x: 0, y: 0, width: 2, depth: 2, topM: 2, rotationDeg: 0 }];
  });
  const t = p.redraw().find((c) => c[0] === 'fillText' && /∠/.test(c[1]));
  assert.ok(t); const deg = Number(/∠(-?\d+)/.exec(t[1])[1]);
  assert.ok(Math.abs(deg - Math.atan2(5, 10) * 180 / Math.PI) < 2, t[1]); // 3.5 m and 1.5 m above the ground, 10 m apart
  p.view.destroy();
});

test('an extra receiver of a mic can move and aim the shared transmitter from the side view and the keyboard', async () => {
  for (const make of [createSideView, createPlanView]) {
    const p = await mount(make, (s) => { const l = mic(s); s.links = [l]; s.people = []; delete s.rack; });
    const src = p.store.getScene().links[0].id;
    p.store.update((s) => { const l = structuredClone(s.links[0]); l.id = 'extra'; l.tx.id = 'extra-tx'; l.rx.id = 'extra-rx'; l.txOf = src; l.rx.pos.x += 1; s.links.push(l); });
    p.store.select('extra-tx'); flush();
    const tx = () => p.store.getScene().links[0].tx, was = structuredClone(tx());
    p.canvas.fire('keydown', { key: 'ArrowUp' });
    assert.notDeepEqual(tx().pos, was.pos, 'the arrow key moves it');
    p.canvas.fire('keydown', { key: make === createSideView ? 'ArrowDown' : 'ArrowRight', altKey: true });
    assert.notDeepEqual(tx().antenna.orientation, was.antenna.orientation, 'Alt and an arrow aims it');
    if (make === createSideView) {
      flush(); const hd = p.canvas.__handles.find((h) => h.kind === 'tx'), z = tx().pos.z;
      p.canvas.fire('pointerdown', { clientX: hd.sx, clientY: hd.sy }); p.canvas.fire('pointermove', { clientX: hd.sx, clientY: hd.sy - 40 }); p.canvas.fire('pointerup', {});
      assert.ok(tx().pos.z > z, 'a drag raises it');
    }
    p.view.destroy();
  }
});

// ---- ripples field mode ----------------------------------------------------------------------------------------------------------------
test('a field picture skipped by the rate limit is redrawn afterwards', async () => {
  const store = createStore(createDefaultScene()), rip = createRipples({ store }), canvas = new El('canvas');
  let asked = 0; rip.attach('plan', canvas, () => { asked++; });
  rip.settings.field = true; rip.settings.on = true;
  const vp = createViewport(), g = fakeCtx(), draw = () => rip.drawPlan(g, th, vp, store.getScene(), 60, 60, store.getScene().links[0]);
  draw(); vp.panBy(30, 0); asked = 0; draw();
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(asked > 0, 'a redraw is requested once the limit has passed');
  rip.destroy();
});

test('side-view ripples pulse at both diversity antennas, on the slice where each is drawn', () => {
  const store = createStore(createDefaultScene()), rip = createRipples({ store }), vp = createViewport();
  store.update((s) => { const l = s.links[0]; l.rx.diversity.enabled = true; l.rx.diversity.antennaB.pos = { x: l.rx.pos.x, y: l.rx.pos.y, z: l.rx.pos.z + 1.5 }; });
  rip.settings.on = true; rip.settings.field = false;
  const scene = store.getScene(), l = scene.links[0], D = Math.hypot(l.rx.pos.x - l.tx.pos.x, l.rx.pos.y - l.tx.pos.y), u = { x: (l.tx.pos.x - l.rx.pos.x) / D, y: (l.tx.pos.y - l.rx.pos.y) / D };
  const sOf = (p) => (p.x - l.rx.pos.x) * u.x + (p.y - l.rx.pos.y) * u.y, at = (z) => vp.worldToScreen(0, -z), near = (c, p) => Math.abs(c[1] - p.x) < 0.01 && Math.abs(c[2] - p.y) < 0.01;
  const seen = { a: 0, b: 0 };
  // the pulse shows only while a ring passes, so step the antennas through a wavelength of rings by moving the transmitter's height
  for (let i = 0; i < 200; i++) {
    store.update((s) => { s.links[0].tx.pos.z = 1 + i * 0.05; });
    const sc = store.getScene(), g = fakeCtx();
    rip.drawSide(g, th, vp, sc, sc.links[0], { u, D, sTx: D, sRx: 0, sOf }, 800, 600);
    const arcs = g.calls.filter((c) => c[0] === 'arc' && c[3] >= 5 && c[3] <= 14);
    if (arcs.some((c) => near(c, at(l.rx.pos.z)))) seen.a++;
    if (arcs.some((c) => near(c, at(l.rx.pos.z + 1.5)))) seen.b++;
  }
  assert.ok(seen.a > 0, 'antenna A pulses'); assert.ok(seen.b > 0, 'antenna B pulses');
  rip.destroy();
});

// ---- meters and timeline ---------------------------------------------------------------------------------------------------------------
test('peak hold falls at a fixed rate however often it is updated', () => {
  let p = peakHold(null, -20, 0, RF_RANGE);
  for (let i = 1; i <= 22; i++) p = peakHold(p, -100, i / 10, RF_RANGE); // one second past the hold time
  assert.ok(Math.abs(p.v - -40) < 0.5, `20 dB per second, got ${p.v}`);
  assert.ok(Math.abs(peakHold(peakHold(null, -20, 0, RF_RANGE), -100, 2.2, RF_RANGE).v - -40) < 0.5);
});

test('the overload lamp and text change at once with the selected link', async () => {
  const store = createStore(createDefaultScene());
  store.update((s) => { const l = structuredClone(s.links[0]); l.id = 'other'; l.tx.id = 'other-tx'; l.rx.id = 'other-rx'; if (l.branches) l.branches.forEach((b, i) => { b.id = 'other-b' + i; }); s.links.push(l); });
  const first = store.getScene().links[0].id, get = rxState.get;
  rxState.get = (id) => (id === first ? { overload: { level: 'overload', headroomDb: -3, compressionDb: 2, distortionPct: 4 }, diversity: null } : null);
  const box = new El(), m = mountMeters({ container: box, store });
  const led = box.all((e) => e.className === 'chip chip-overload')[0], text = box.all((e) => e.className === 'hint meters-ov')[0];
  assert.equal(led.hidden, false); assert.match(text.textContent, /OVERLOAD/);
  store.select('other-tx');
  assert.equal(led.hidden, true); assert.equal(text.textContent, '');
  m.destroy(); rxState.get = get;
});

test('the timeline level range covers both diversity antennas', () => {
  const r = rfRange([{ rfDbm: -50, thresholdDbm: -80, aDbm: -50, bDbm: -104 }]);
  assert.ok(r.min <= -104, `range starts at ${r.min}`);
});

// ---- coverage panel --------------------------------------------------------------------------------------------------------------------
test('suggested fixes are worked out in the combine mode shown, and Apply edits the link they were made for', async () => {
  const store = createStore(createDefaultScene());
  store.update((s) => {
    const base = s.links.find((l) => l.kind === 'iem') || s.links[0];
    const mk = (id) => { const l = structuredClone(base); l.id = id; l.tx.id = id + '-tx'; l.rx.id = id + '-rx'; (l.branches || []).forEach((b, i) => { b.id = `${id}-b${i}`; }); return l; };
    s.links = [mk('one'), mk('two')]; s.people = []; delete s.coverage; delete s.rack;
    for (const l of s.links) { l.kind = 'iem'; l.tx.powerDbm = 0; const b0 = l.branches ? l.branches[0] : { id: l.id + '-b0', pos: l.tx.pos, antenna: l.tx.antenna, chain: l.chain || [] }; l.branches = [b0, { ...structuredClone(b0), id: l.id + '-b1', pos: { x: 1, y: 7, z: 2 } }]; }
    s.zones = [{ id: 'z', name: 'Zone', polygon: [{ x: 8, y: 5 }, { x: 11, y: 5 }, { x: 11, y: 8 }, { x: 8, y: 8 }], requiredMarginDb: 60 }];
  });
  store.select('two-tx');
  const get = coverage.get;
  coverage.get = () => ({ computing: false, cellM: 0.5, rxHeight: 1.2, zones: [{ zoneId: 'z', stats: { pass: false, passFraction: 0.2, minDbm: -90, meanDbm: -80, worstPoint: { x: 9, y: 6 } } }] });
  const box = new El(), c = mountCoverage({ container: box, store });
  const button = (t) => box.all((e) => e.tag === 'button' && e.textContent === t);
  button('Suggest fixes')[0].fire('click');
  await new Promise((r) => setTimeout(r, 40));
  while (!/Ranked|No simple|Could not/.test(box.textContent)) await new Promise((r) => setTimeout(r, 40));
  const want = suggestFix(store.getScene(), 'two', 'z', { mode: 'power' });
  assert.ok(want.length > 0, 'the zone has a fix');
  for (const s of want) assert.ok(box.textContent.includes(s.description), s.description);
  const shown = box.all((e) => e.tag === 'li').map((e) => e.textContent);
  want.forEach((s, i) => assert.ok(shown[i].includes(`min ${s.deltaMinDb >= 0 ? '+' : ''}${s.deltaMinDb.toFixed(1)} dB`), shown[i]));
  store.select('z'); // choosing the zone row moves the panel to the first link
  const before = JSON.stringify(store.getScene().links[1]);
  button('Apply')[0].fire('click');
  assert.notEqual(JSON.stringify(store.getScene().links[1]), before, 'the suggestion was applied to its own link');
  c.destroy(); coverage.get = get;
});
