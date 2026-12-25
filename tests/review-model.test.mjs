import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../js/store.js';
import * as A from '../js/actions.js';
import { createDefaultScene, createDefaultLink, createBranch, createChainItem, validateScene, migrateScene, syncScene } from '../js/model/scene.js';
import { solveLink, solveBranches } from '../js/model/rf.js';
import { coverageGrid, zoneRequirement } from '../js/model/coverage.js';
import { solveDiversity } from '../js/model/diversity.js';
import { evenOrderImd } from '../js/model/imd.js';
import { itemsOfLink, combineSensitivity } from '../js/model/assumptions-in-use.js';
import { coordinationSummary } from '../js/model/plan-export.js';
import { inventoryRows, inventoryTotals } from '../js/model/inventory.js';
import { digitalLinkState, analogVsDigitalCurve } from '../js/model/digital.js';
import { absolutePos } from '../js/model/floor.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);
const sceneWith = (...links) => { const s = createDefaultScene(); s.links = links; return s; };
const invalid = (edit, re) => {
  const s = createDefaultScene(); edit(s);
  const v = validateScene(s);
  assert.equal(v.ok, false, `accepted: ${edit}`);
  assert.ok(v.errors.some((e) => re.test(e)), v.errors.join('; '));
};

test('even-order products are judged against the receiver chosen in imd.rxLinkId', () => {
  const a = createDefaultLink('mic'), b = createDefaultLink('mic');
  a.freqMHz = 600; b.freqMHz = 1000;
  const s = sceneWith(a, b), t0 = s.imd.transmitters[0] || { pos: { x: 3, y: 4, z: 1.5 }, antenna: a.tx.antenna };
  s.imd.transmitters = [470, 530].map((freqMHz, i) => ({ ...structuredClone(t0), id: `t${i}`, freqMHz, powerDbm: 17 }));
  const at = (id) => { s.imd.rxLinkId = id; return evenOrderImd(s, a.rx.pos).products.find((p) => Math.abs(p.fMHz - 1000) < 1e-6); };
  assert.notEqual(at(a.id).severity, 'critical');
  assert.equal(at(b.id).severity, 'critical');
});

test('validateScene rejects numeric strings', () => {
  invalid((s) => { s.links[0].freqMHz = '600'; }, /freqMHz/);
  invalid((s) => { s.stage.width = '12'; }, /stage/);
  invalid((s) => { s.zones = [{ id: 'z1', name: 'Z', polygon: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], zMin: 0, zMax: 2, requiredMarginDb: 10, passAreaFraction: '0.9' }]; }, /passAreaFraction/);
  invalid((s) => { s.imd.channelBwKHz = '200'; }, /channelBwKHz/);
  invalid((s) => { s.links[0].telemetry.battery.startPercent = '50'; }, /telemetry/);
  invalid((s) => { s.links[0].telemetry.battery.timeScale = '60'; }, /telemetry/);
  invalid((s) => { s.links[0].rx.diversity.switchMs = '30'; }, /diversity/);
});

test('validateScene bounds the level, noise and diversity figures', () => {
  invalid((s) => { s.environment.fadeMarginDb = 1e300; }, /fadeMarginDb/);
  invalid((s) => { s.environment.bodyLossDb = 1e300; }, /bodyLossDb/);
  invalid((s) => { s.environment.externalNoise = 1e6; }, /externalNoise/);
  invalid((s) => { s.links[0].tx.antenna.gainDbi = 1e300; }, /gainDbi/);
  invalid((s) => { s.links[0].rx.overload = { iip3Dbm: 'x' }; }, /overload/);
  invalid((s) => { s.links[0].rx.overload = { p1dBDbm: 1e300 }; }, /overload/);
  invalid((s) => { s.links[0].rx.diversity.hysteresisDb = -3; }, /diversity/);
  invalid((s) => { s.links[0].rx.diversity.antennaB.pos.x = 1e300; }, /diversity/);
});

test('a scene with unusable zones is reported, not thrown on', () => {
  for (const zones of [null, 5, {}]) {
    const s = createDefaultScene(); s.zones = zones;
    const m = migrateScene(s);
    assert.ok(validateScene(m).errors.some((e) => /zones/.test(e)));
  }
});

test('legacy tilt: antenna B without its own aim takes the aim of A before the tilt of A', () => {
  const old = (tiltB) => {
    const s = createDefaultScene(), l = s.links[0];
    l.rx.antenna = { type: 'paddle', gainDbi: 2, orientation: { az: 90, el: 0 }, polarisation: 'vertical', tiltDeg: 10 };
    l.rx.diversity.antennaB.orientation = null;
    l.rx.diversity.antennaB.antenna = { type: 'paddle', gainDbi: 4, polarisation: 'vertical', tiltDeg: tiltB };
    return migrateScene(s).links[0].rx;
  };
  const rx = old(5);
  assert.equal(rx.antenna.orientation.el, 10);
  assert.deepEqual(rx.diversity.antennaB.orientation, { az: 90, el: 5 });
  assert.deepEqual(old(0).diversity.antennaB.orientation, { az: 90, el: 0 });
});

test('an extra bodypack hears every antenna of its IEM transmitter', () => {
  const a = createDefaultLink('iem'), x = createDefaultLink('iem');
  a.branches = [structuredClone(createBranch()), createBranch({ pos: { x: 11, y: 2, z: 2 } })];
  a.splitter = { preset: 'splitter-2', insertionLossDb: 0.5 };
  x.txOf = a.id; x.rx.pos = structuredClone(a.rx.pos); x.rx.antenna = structuredClone(a.rx.antenna);
  const s = syncScene(sceneWith(a, x)), [p, q] = s.links;
  assert.equal(q.branches.length, 2);
  near(solveLink(s, q).inputPowerDbm, solveLink(s, p).inputPowerDbm, 1e-9);
  const ids = q.branches.map((b) => b.id);
  syncScene(s);
  assert.deepEqual(s.links[1].branches.map((b) => b.id), ids, 'branch ids are stable');
  s.links[0].branches.length = 1; delete s.links[0].splitter; syncScene(s);
  assert.equal(s.links[1].branches.length, 1);
  assert.equal(s.links[1].splitter, undefined);
  assert.equal(validateScene(s).ok, true, validateScene(s).errors.join('; '));
});

test('diversity spacing counts the height of the floor under each antenna', () => {
  const s = sceneWith(createDefaultLink('mic')), l = s.links[0];
  s.stage.heightM = 1.5;
  l.rx.pos = { x: 5, y: 1, z: 2 };
  l.rx.diversity.enabled = true; l.rx.diversity.antennaB.pos = { x: 5, y: -1, z: 2 };
  const a = absolutePos(s, l.rx.pos), b = absolutePos(s, l.rx.diversity.antennaB.pos);
  assert.notEqual(a.z, b.z);
  near(solveDiversity(s, l).spacingM, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z), 1e-9);
});

test('coverage of a point-to-point link includes its fade margin and diffraction', () => {
  const l = createDefaultLink('p2p');
  l.p2p = { ...(l.p2p || {}), fadeMarginDb: 12, obstacle: { distanceM: 400, heightM: 30 } };
  const s = sceneWith(l), r = solveLink(s, l);
  near(solveBranches(s, l, l.rx.pos).combinedDbm, r.inputPowerDbm, 0.01);
  const c = 1, p = l.rx.pos;
  const g = coverageGrid(s, l.id, { cellM: c, bounds: { x0: p.x - 0.5, y0: p.y - 0.5, x1: p.x + 0.5, y1: p.y + 0.5 } });
  near(g.levelDbm[0], r.inputPowerDbm, 0.01);
  assert.equal(zoneRequirement(s, l, { requiredMarginDb: 20 }).appliedMarginDb, 8);
});

test('crowd absorption is counted once in the assumptions', () => {
  const s = createDefaultScene(), l = s.links.find((k) => k.kind === 'mic') || s.links[0];
  const res = { ...solveLink(s, l) };
  res.paths = [{ kind: 'direct', wallLossDb: 8, crowdLossDb: 8 }];
  const items = itemsOfLink(s, l, res).filter((i) => /crowd|audience/.test(i.id));
  assert.deepEqual(items.map((i) => i.id), ['crowd-loss']);
  assert.equal(combineSensitivity(items).worstCaseDb, 4);
});

test('an extra receiver is not a clashing frequency in the plan summary', () => {
  const st = createStore(createDefaultScene());
  const before = coordinationSummary(st.getScene());
  assert.ok(A.addReceiverFor(st, st.getScene().links[0].id));
  const after = coordinationSummary(st.getScene());
  assert.equal(after.frequencies, before.frequencies);
  assert.deepEqual(after.overlapWarnings, before.overlapWarnings);
});

test('a new receiver brings its diversity antenna B along', () => {
  const st = createStore(createDefaultScene()), id = st.getScene().links.find((l) => l.kind === 'mic').id;
  st.update((d) => { d.links.find((l) => l.id === id).rx.pos = { x: 40, y: 20, z: 2 }; });
  const gap = (l) => Math.hypot(l.rx.pos.x - l.rx.diversity.antennaB.pos.x, l.rx.pos.y - l.rx.diversity.antennaB.pos.y);
  const x = A.addReceiverFor(st, id);
  near(gap(st.getScene().links.find((l) => l.id === x)), 0.6, 0.01);
  const m = A.addLink(st, 'mic');
  near(gap(st.getScene().links.find((l) => l.id === m)), 0.6, 0.01);
});

test('updateZone cannot leave a zone that fails to load', () => {
  const st = createStore(createDefaultScene()), id = A.addZone(st, {});
  A.updateZone(st, id, { zMin: 5 });
  assert.equal(validateScene(st.getScene()).ok, true, validateScene(st.getScene()).errors.join('; '));
  A.updateZone(st, id, { zMin: 3, zMax: 5 });
  const z = st.getScene().zones.find((q) => q.id === id);
  assert.deepEqual([z.zMin, z.zMax], [3, 5]);
});

test('the analogue against digital curve uses the same implementation loss as the link state', () => {
  const cfg = { fixedOrder: null, implLossDb: 6 }, c = analogVsDigitalCurve(8, 40, 65, { digital: cfg });
  c.cnr.forEach((cnr, i) => {
    if (!c.digitalOrder[i]) return;
    const floor = -174 + 10 * Math.log10(200e3) + 6;
    const r = digitalLinkState(floor + cnr, { ...cfg, noiseBwKHz: 200, noiseFigureDb: 6, fixedOrder: c.digitalOrder[i] }, null, 0);
    const q = analogVsDigitalCurve(cnr, cnr, 1, { digital: { ...cfg, noiseBwKHz: 200, noiseFigureDb: 6 } }).digitalQuality[0];
    near(q, 100 * (1 - r.frameErrorRate), 1e-6, `at ${cnr} dB`);
  });
});

test('the pack list counts every IEM antenna run once', () => {
  const a = createDefaultLink('iem'), x = createDefaultLink('iem');
  a.chain = [createChainItem('cable', { cableType: 'rg213', lengthM: 10 })];
  a.branches = [createBranch(), createBranch({ pos: { x: 11, y: 2, z: 2 }, chain: [createChainItem('cable', { cableType: 'lmr-400', lengthM: 7 })] })];
  x.txOf = a.id;
  const s = syncScene(sceneWith(a, x)), t = inventoryTotals(inventoryRows(s), s);
  assert.equal(t.antennas.reduce((n, q) => n + q.count, 0), 2);
  assert.equal(t.cables.reduce((n, q) => n + q.count, 0), 2);
  assert.equal(t.cables.reduce((n, q) => n + q.lengthM, 0), 17);
});

test('room walls enclose the stage', () => {
  const st = createStore(createDefaultScene()), ids = A.addRoomWalls(st), s = st.getScene();
  const xs = s.reflectors.filter((r) => ids.includes(r.id)).flatMap((r) => [r.p1.x, r.p2.x]);
  near(-Math.min(...xs), Math.max(...xs) - s.stage.width, 1e-9, 'same gap on each side of the stage');
  assert.ok(Math.min(...xs) < 0 && Math.max(...xs) > s.stage.width);
  const ys = s.reflectors.filter((r) => ids.includes(r.id)).flatMap((r) => [r.p1.y, r.p2.y]), t = s.reflectors.find((r) => r.id === ids[0]).thicknessM;
  near(Math.min(...ys), -t / 2, 1e-9, 'the back wall stands flush behind the stage, not a stage depth away');
  assert.equal(Math.max(...ys), 25);
  st.update((d) => { d.stage.depth = 40; });
  const deep = A.addRoomWalls(st), front = st.getScene().reflectors.find((r) => r.id === deep[1]);
  assert.equal(front.p1.y, 50, 'the front wall clears a stage deeper than 25 m');
});

test('a bodypack takes its diversity antenna B along when its person moves', () => {
  const st = createStore(createDefaultScene()), iem = createDefaultLink('iem');
  iem.rx.diversity.enabled = true;
  st.update((d) => { d.links.push(iem); });
  const pid = A.addPerson(st); A.assignIem(st, pid, iem.id);
  assert.equal(st.getScene().people.find((p) => p.id === pid).iemLinkId, iem.id);
  const gap = () => { const r = st.getScene().links.find((l) => l.id === iem.id).rx, b = r.diversity.antennaB.pos; return { x: b.x - r.pos.x, y: b.y - r.pos.y, z: b.z - r.pos.z }; };
  const before = gap();
  A.movePerson(st, pid, { x: 9, y: 6 });
  for (const k of ['x', 'y', 'z']) near(gap()[k], before[k], 1e-9, k);
});

test('surroundingsKey changes with the room, ignores the links, and is built once per scene object', async () => {
  const { surroundingsKey } = await import('../js/model/scene-key.js');
  const a = { environment: { floor: 'concrete' }, crowds: [], links: [{ id: 'l1' }] };
  const k = surroundingsKey(a);
  assert.equal(surroundingsKey(a), k);
  assert.equal(surroundingsKey({ ...a, links: [] }), k, 'links are not part of the surroundings');
  assert.notEqual(surroundingsKey({ ...a, crowds: [{ id: 'c' }] }), k);
  assert.equal(surroundingsKey(null), '');
});

test('combined transmit antennas report the worst branch compression and take it off the margin', async () => {
  const { boosterOverloadReport } = await import('../js/examples.js');
  const { solveLink } = await import('../js/model/rf.js');
  const sc = structuredClone(boosterOverloadReport('overloaded').scene), l = sc.links[0];
  const boosted = l.chain; l.chain = [];
  l.branches = [
    { id: 'branch0', name: 'A', chain: l.chain, antenna: l.tx.antenna, pos: l.tx.pos },
    { id: 'b1', name: 'B', chain: boosted, antenna: structuredClone(l.tx.antenna), pos: { ...l.tx.pos } },
  ];
  const r = solveLink(sc, l);
  assert.ok(r.compression && r.compression.totalDb > 3, 'compression of the boosted branch is reported');
  assert.ok(r.warnings.some((w) => /compression/.test(w)), 'and warned about');
  assert.equal(r.cascade.compression, r.compression);
  const first = solveLink(sc, { ...l, branches: undefined });
  assert.ok(Math.abs(r.marginDb - (first.marginDb + r.branchCombine.deltaDb - r.compression.totalDb)) < 0.01, 'margin drops by the compression loss');
});

test('setBranchCableLength adds a cable to a branch that has none and edits an existing one', async () => {
  const { createStore } = await import('../js/store.js');
  const { createDefaultScene, createDefaultLink } = await import('../js/model/scene.js');
  const { addBranch, setBranchCableLength } = await import('../js/actions.js');
  const sc = createDefaultScene(); const link = createDefaultLink('iem'); link.chain = []; link.branches = [{ id: 'branch0', name: 'Antenna 1', chain: link.chain, antenna: link.tx.antenna, pos: link.tx.pos }]; sc.links = [link];
  const st = createStore(sc);
  addBranch(st, link.id);
  const id = st.getScene().links[0].branches[1].id;
  const { updateBranch } = await import('../js/actions.js');
  updateBranch(st, link.id, id, { chain: [] });
  assert.equal(st.getScene().links[0].branches[1].chain.length, 0, 'starts with no cable');
  assert.equal(setBranchCableLength(st, link.id, id, 12), true);
  const cable = () => st.getScene().links[0].branches[1].chain.find((c) => c.kind === 'cable');
  assert.equal(cable().lengthM, 12);
  setBranchCableLength(st, link.id, id, 5); assert.equal(cable().lengthM, 5);
  assert.equal(setBranchCableLength(st, link.id, 'nope', 5), false);
});
