// App glue: store -> toolbar, results readout, canvas views.
import { TONE_MPX_EXAMPLES } from './examples.js';
import { tone as toneState, resetToneOnLoad } from './ui/toneState.js';
import { ownsUndo } from './ui/undoKey.js';
import { createStore } from './store.js';
import { createDefaultScene, createDefaultLink, deserialize, serialize } from './model/scene.js';
import { solveLink } from './model/rf.js';
import { SURFACES } from './model/library.js';
import { setUnits, setPath, setLinkField, loadExample, resetScene, newScene } from './actions.js';
import { EXAMPLES } from './examples.js';
import { rxState } from './rxTracker.js';
import { telemetry } from './telemetryTracker.js';
import { digital } from './digitalTracker.js';
import { coverage } from './coverageTracker.js';
import { imd } from './imdTracker.js';
import { buildShareLink, decodeScene, parseHash } from './share.js';
import { buildReportData } from './reportData.js';
import { startWalk, startMultiWalk, stopWalk, isWalking } from './walk.js';
import { planWalkAll } from './ui/walkall.js';
import { downloadScene, loadSceneFromFile } from './io.js';
import { squelch, history } from './squelchTracker.js';
import { mpx } from './mpxTracker.js';
import { formatPower, formatLength, formatDb } from './model/units.js';
import { mountWelcome } from './ui/onboarding.js';
import { mountHelp } from './ui/help.js';
import { mountScenes } from './ui/scenes.js';
import { mountCompare } from './ui/compare.js';
import { mountRack } from './ui/rackUi.js';
import { mountVenueBuilder } from './ui/venueBuilderUi.js';
import { mountCoordination } from './ui/coordination.js';
import { mountGlossary } from './ui/glossary.js';
import { mountPanels } from './ui/panels.js';
import { mountBottomResize } from './ui/bottomResize.js';
import { activeLink as pickActiveLink, solveCached } from './view/util.js';
import { confirmDialog } from './ui/confirmDialog.js';
import { budgetExtras, modeContrast } from './ui/budgetExtras.js';
import { confidenceView, assumptionRows } from './ui/assumptionsUi.js';
import { modeReport } from './model/digital-link.js';
import { fresnelView, fresnelFor } from './view/fresnelDraw.js';
import { pathRows } from './ui/fields.js';

const $ = (id) => document.getElementById(id);
// The storage key keeps its original, pre-rename name on purpose: changing it would orphan scenes people already saved.
const STORAGE_KEY = 'rf-power-planner.scene.v1';

const browserHistory = window.history; // the sample history module below is also called `history`
let hadStoredScene = false;
let staleCleared = false;
function loadInitialScene() {
  try {
    const text = localStorage.getItem(STORAGE_KEY);
    if (text) { const sc = deserialize(text); hadStoredScene = true; return sc; }
  } catch {
    // Stale or corrupt saved state (old schema, hand-edited, truncated): drop it so it cannot fail again, start from the default.
    try { localStorage.removeItem(STORAGE_KEY); } catch { /* storage unavailable */ }
    staleCleared = true;
  }
  return createDefaultScene();
}

let loadError = ''; // sticky until the next successful load or edit
function showError(msg) {
  const el = $('app-error');
  el.textContent = msg || '';
  el.hidden = !msg;
}

const store = createStore(loadInitialScene());
rxState.install(squelch);
telemetry.install(squelch, store);
digital.install(squelch);
coverage.install(store);
imd.install(store, squelch);
mpx.install(squelch); // MPX state + pilot squelch ride on the squelch tracker
squelch.attach(store); // before views mount so they can read the state
history.attach(store, squelch);
// the link the user is working on: the selected item's link, else the first link
const activeLink = () => pickActiveLink(store.getScene(), store.getSelection());

// ---- toolbar -------------------------------------------------------------

for (const [id, s] of Object.entries(SURFACES)) {
  const opt = document.createElement('option');
  opt.value = id;
  opt.textContent = s.name;
  $('floor').append(opt);
}

$('btn-two-ray').addEventListener('click', () => store.update((d) => { d.environment.model = 'two-ray'; }));
$('btn-free-space').addEventListener('click', () => store.update((d) => { d.environment.model = 'free-space'; }));
$('floor').addEventListener('change', (e) => store.update((d) => { d.environment.floor = e.target.value; }));
for (const b of document.querySelectorAll('[data-power]')) b.addEventListener('click', () => setUnits(store, { power: b.dataset.power }));
for (const b of document.querySelectorAll('[data-length]')) b.addEventListener('click', () => setUnits(store, { length: b.dataset.length }));

$('btn-save').addEventListener('click', () => {
  try { downloadScene(store.getScene()); showError(''); } catch (err) { showError(`Could not save: ${err.message}`); }
});
$('btn-load').addEventListener('click', () => $('file-load').click());
$('file-load').addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const res = await loadSceneFromFile(file);
  if (!res.ok) { loadError = `Could not load ${file.name}: ${res.error}`; showError(loadError); return; }
  loadError = '';
  stopWalk();
  store.setScene(res.scene);
  store.select(null);
  history.clear();
  $('example-note').hidden = true;
  renderWalk();
});
let walkAll = false; // true while the running walk is the shared 'Walk all' one
function renderWalk() {
  if (!isWalking()) walkAll = false;
  $('btn-walk').setAttribute('aria-pressed', String(isWalking() && !walkAll));
  $('btn-walk').textContent = isWalking() ? 'Stop walk' : 'Walk';
  $('btn-walk-all').setAttribute('aria-pressed', String(isWalking() && walkAll));
  $('btn-walk-all').textContent = isWalking() && walkAll ? 'Stop all' : 'Walk all';
}
$('btn-walk-all').addEventListener('click', () => {
  if (isWalking()) { stopWalk(); renderWalk(); return; }
  const plan = planWalkAll(store.getScene());
  const speed = parseFloat($('walk-speed').value);
  const ctl = plan.items.length ? startMultiWalk(store, plan.items, { offset: plan.offset, speedMps: Number.isFinite(speed) && speed > 0 ? speed : undefined, onStop: renderWalk }) : null;
  if (!ctl) { showStatus('Nothing to walk: there is no microphone link or Intermod transmitter that is free to move (position-locked items stay put).', 4000); return; }
  walkAll = true;
  renderWalk();
});
$('btn-walk').addEventListener('click', () => {
  if (isWalking()) { stopWalk(); return; }
  const speed = parseFloat($('walk-speed').value);
  const ctl = startWalk(store, activeLink().id, { to: $('walk-to').value, speedMps: Number.isFinite(speed) && speed > 0 ? speed : undefined, onStop: renderWalk });
  if (!ctl && store.getScene().links.length) showStatus('This item is position-locked. Unlock it to walk it.', 4000);
  renderWalk();
});
for (const ex of EXAMPLES) {
  const opt = document.createElement('option');
  opt.value = ex.id;
  opt.textContent = ex.title;
  $('examples').append(opt);
}
resetToneOnLoad(store, toneState); // before the example's own tone settings below
const TONE_EXAMPLE_KEYS = { 'tone-pilot-products': 'products', 'tone-pilot-beat': 'beat', 'tone-sweep-pilot': 'sweep', 'tone-key-harmonics': 'tone-key', 'tone-overdeviation': 'overdev' };
function applyExample(id) {
  const ex = loadExample(store, id, { onStop: renderWalk });
  if (!ex) return false;
  if (TONE_EXAMPLE_KEYS[id]) { const { tonePct, pilotPct, overloadDb } = TONE_MPX_EXAMPLES[TONE_EXAMPLE_KEYS[id]].settings; toneState.set({ tonePct, pilotPct, overloadDb }); } // the tone sliders follow the example
  history.clear();
  document.dispatchEvent(new CustomEvent('rf-example-loaded', { detail: { id } })); // the spectra open on the tab that suits the example
  $('example-title').textContent = ex.title + '.';
  $('example-text').textContent = ex.note;
  $('example-note').hidden = false;
  renderWalk();
  return true;
}
$('examples').addEventListener('change', (e) => {
  const id = e.target.value;
  e.target.value = '';
  if (!id) return;
  applyExample(id);
});
$('example-dismiss').addEventListener('click', () => { $('example-note').hidden = true; });
// ---- share link, shared-scene confirmation, report -----------------------------------------------------------

let statusTimer = null;
function showStatus(msg, ms = 4000) {
  const el = $('share-status');
  el.textContent = msg;
  el.hidden = !msg;
  if (statusTimer) clearTimeout(statusTimer);
  if (msg) statusTimer = setTimeout(() => { el.hidden = true; }, ms);
}

$('btn-share').addEventListener('click', async () => {
  let link;
  try { link = await buildShareLink(store.getScene(), location.origin + location.pathname + location.search); } catch (err) { showError(err.message); return; }
  let copied = false, prompted = false;
  try { await navigator.clipboard.writeText(link.url); copied = true; } catch { /* clipboard unavailable: fall back to a prompt */ }
  if (!copied) { try { window.prompt('Copy this link', link.url); prompted = true; } catch { /* ignore */ } }
  if (!copied && !prompted) { showStatus('Copy this link: ' + link.url + (link.venueOmitted && link.message ? ' ' + link.message : ''), 20000); return; }
  const note = 'The whole scene is stored in the link itself; nothing is uploaded.';
  showStatus((copied ? 'Copied. ' : '') + (link.warn ? `Long link (${(link.size / 1024).toFixed(1)} KB): some apps may cut it. ` : '') + note + (link.venueOmitted && link.message ? ' ' + link.message : ''), link.venueOmitted ? 10000 : 6000);
});

let pendingShared = null;
function askToLoad(text, apply) {
  pendingShared = apply;
  $('share-bar-text').textContent = text;
  $('share-bar').hidden = false;
}
$('share-load').addEventListener('click', () => { const f = pendingShared; pendingShared = null; $('share-bar').hidden = true; if (f) f(); });
$('share-ignore').addEventListener('click', () => { pendingShared = null; $('share-bar').hidden = true; });

async function handleHash() {
  const h = parseHash(location.hash);
  if (!h) return;
  try { browserHistory.replaceState(null, '', location.pathname + location.search); } catch { /* ignore */ }
  if (h.kind === 'scene') {
    const r = await decodeScene(h.token);
    if (!r.ok) { showError(`Could not open the shared link: ${r.error}`); return; }
    askToLoad('Load shared scene? It replaces your current scene (use Save first to keep it).' + (r.venueOmitted && r.message ? ' ' + r.message : ''), () => { store.setScene(r.scene); store.select(null); stopWalk(); history.clear(); $('example-note').hidden = true; if (r.venueOmitted && r.message) showStatus(r.message, 10000); });
  } else if (h.kind === 'example') {
    const known = EXAMPLES.some((e) => e.id === h.id);
    if (!known) { showError('That example link is not known.'); return; }
    if (!hadStoredScene) applyExample(h.id);
    else askToLoad('Load the example from this link? It replaces your current scene.', () => applyExample(h.id));
  }
}

function reportResults() {
  const link = activeLink();
  const id = link.id;
  return {
    squelch: squelch.get(id), rx: rxState.get(id), digital: digital.get(id), telemetry: telemetry.get(id), coverage: coverage.get(id), imd: imd.get(),
  };
}
// Modulation lab (educational overlay, loaded on first use)
let modLab = null;
$('btn-modlab').addEventListener('click', async () => {
  try {
    if (!modLab) { const mod = await import('./view/modLab.js'); modLab = mod.mountModLab({ container: $('modlab'), store }); }
    modLab.isOpen() ? modLab.close() : modLab.open();
  } catch (err) {
    console.error(err);
    showError(`Could not open the modulation lab: ${err.message}`);
  }
});
// VNA lab (virtual network analyser overlay, loaded on first use)
let vnaLab = null;
$('btn-vnalab').addEventListener('click', async () => {
  try {
    if (!vnaLab) { const mod = await import('./view/vnaLab.js'); vnaLab = mod.mountVnaLab({ container: $('vnalab'), store }); }
    vnaLab.isOpen() ? vnaLab.close() : vnaLab.open();
  } catch (err) {
    console.error(err);
    showError(`Could not open the VNA lab: ${err.message}`);
  }
});
$('btn-report').addEventListener('click', async () => {
  try {
    const mod = await import('./view/report.js');
    const open = mod.openReport || mod.mountReport;
    if (typeof open !== 'function') throw new Error('the report view is not available');
    open({ store, getData: () => buildReportData(store.getScene(), activeLink().id, reportResults()) });
  } catch (err) {
    console.error(err);
    showError(`Could not open the report: ${err.message}`);
  }
});

$('btn-batt').addEventListener('click', () => {
  const link = activeLink();
  if (link && link.telemetry) setLinkField(store, link.id, 'telemetry.battery.running', !link.telemetry.battery.running);
});
$('btn-batt-reset').addEventListener('click', () => {
  const link = activeLink();
  if (!link || !link.telemetry) return;
  setLinkField(store, link.id, 'telemetry.battery.running', false);
  telemetry.reset(link.id);
});
$('batt-scale').addEventListener('change', (e) => {
  const v = parseFloat(e.target.value), link = activeLink(), tl = link && link.telemetry;
  if (!tl || !tl.battery) return;
  if (Number.isFinite(v) && v >= 1) setLinkField(store, link.id, 'telemetry.battery.timeScale', v);
  else e.target.value = tl.battery.timeScale;
});
// Reset to the default scene (asks first; undoable) and let the autosave overwrite the stored copy.
$('btn-new').addEventListener('click', async () => {
  const ok = await confirmDialog({ title: 'Start a new empty plan?', message: 'Your current scene is replaced by the stage with no radio items. You can press Undo straight afterwards, or use Save first to keep a copy.', confirmText: 'New plan', opener: $('btn-new') });
  if (!ok) return;
  stopWalk();
  newScene(store);
  toneState.reset();
  history.clear();
  loadError = '';
  $('example-note').hidden = true;
  renderWalk();
  showStatus('New empty plan with the stage. Add radio items from the Radio panel. Undo brings the previous scene back.', 5000);
});
$('btn-reset').addEventListener('click', async () => {
  const ok = await confirmDialog({ title: 'Reset to the default scene?', message: 'Your current scene is replaced. You can press Undo straight afterwards, or use Save first to keep a copy.', confirmText: 'Reset', opener: $('btn-reset') });
  if (!ok) return;
  stopWalk();
  resetScene(store);
  toneState.reset();
  history.clear();
  loadError = '';
  $('example-note').hidden = true;
  renderWalk();
  showStatus('Reset to the default scene. Undo brings the previous one back.', 5000);
});
// Replace the scene with one from the saved-scenes list (undoable).
function loadSavedScene(scene, name) {
  stopWalk();
  store.setScene(scene, { resetHistory: false });
  store.select(null);
  history.clear();
  loadError = '';
  $('example-note').hidden = true;
  renderWalk();
  showStatus(`Loaded "${name}". Undo brings the previous scene back.`, 5000);
}
$('btn-undo').addEventListener('click', () => store.undo());
$('btn-redo').addEventListener('click', () => store.redo());

document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z') return;
  if (ownsUndo(e.target)) return;
  e.preventDefault();
  if (e.shiftKey) store.redo(); else store.undo();
});

// ---- render --------------------------------------------------------------

function renderToolbar(scene) {
  const link = pickActiveLink(scene, store.getSelection());
  const press = (id, on) => $(id).setAttribute('aria-pressed', String(on));
  const sideName = $('side-link'); if (sideName) sideName.textContent = link.name || '';
  press('btn-two-ray', scene.environment.model === 'two-ray');
  press('btn-free-space', scene.environment.model === 'free-space');
  for (const b of document.querySelectorAll('[data-power]')) b.setAttribute('aria-pressed', String(b.dataset.power === scene.units.power));
  for (const b of document.querySelectorAll('[data-length]')) b.setAttribute('aria-pressed', String(b.dataset.length === scene.units.length));
  $('floor').value = scene.environment.floor;
  const tl = link.telemetry;
  $('btn-batt').hidden = $('btn-batt-reset').hidden = !tl || !tl.enabled;
  if (tl) {
    $('btn-batt').setAttribute('aria-pressed', String(tl.battery.running));
    $('btn-batt').textContent = tl.battery.running ? 'Battery: Pause' : 'Battery: Start';
    if (document.activeElement !== $('batt-scale')) $('batt-scale').value = tl.battery.timeScale;
  }
  $('btn-undo').disabled = !store.canUndo();
  $('btn-redo').disabled = !store.canRedo();
}

function renderWarnings(list) {
  const ul = $('r-warnings');
  const items = Array.isArray(list) ? list : [];
  const sig = items.join('');
  if (ul.dataset.sig === sig) return;
  ul.dataset.sig = sig;
  ul.replaceChildren(...items.map((t) => { const li = document.createElement('li'); li.textContent = t; return li; }));
  ul.hidden = items.length === 0;
}

import { peoplePathRows, peopleBudgetRows } from './ui/peopleUi.js';
import { noiseBudgetRows, noisePathRows } from './ui/noiseUi.js';
import { crowdBudgetRows, crowdPathRows } from './ui/crowdUi.js';
import { addCrowd } from './actionsAreas.js';
import { newCrowdPartial } from './ui/crowdUi.js';
import { mountBuildStamp, watchForUpdate } from './ui/buildStamp.js';
import { mountOpenFade } from './ui/openFade.js';
mountBuildStamp();
watchForUpdate();
mountOpenFade();
function renderExtras(r, scene = null, link = null) {
  const dl = $('readout-extra');
  const rows = budgetExtras(r, fresnelView.on && scene && link ? fresnelFor(scene, link) : null, scene && link ? [...peopleBudgetRows(scene, link, (l) => solveLink(scene, l)), ...noiseBudgetRows(r && r.noiseSources), ...crowdBudgetRows(r)] : []);
  const sig = JSON.stringify(rows);
  if (dl.dataset.sig === sig) return;
  dl.dataset.sig = sig;
  dl.replaceChildren(...rows.map((x) => {
    const d = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = x.label; dd.textContent = x.value; dd.dataset.severity = x.severity;
    d.append(dt, dd); return d;
  }));
  dl.hidden = rows.length === 0;
}

// Assumptions chip: solves every link for the scene list, so it is memoised by scene and throttled while the scene changes every frame (walk)
let assumpKey = null, assumpAt = 0, assumpTimer = null;
function renderAssumptions(scene, link, r) {
  const chip = $('assump-chip'), sum = $('assump-summary'), body = $('assump-body');
  let v = null;
  try { v = r && link ? confidenceView(scene, link, r) : null; } catch { v = null; }
  if (!v) { chip.hidden = true; return; }
  const sig = JSON.stringify([v.chip, v.items.map((x) => [x.id, x.value])]);
  if (chip.dataset.sig === sig) return;
  chip.dataset.sig = sig;
  chip.hidden = false; chip.dataset.proven = String(v.proven);
  sum.textContent = v.chip;
  body.replaceChildren();
  for (const x of v.reasons) { const p = document.createElement('p'); p.className = 'assump-reason'; p.textContent = x; body.append(p); }
  const rows = assumptionRows(v.items, scene);
  if (!rows.length) { const p = document.createElement('p'); p.className = 'hint'; p.textContent = 'No assumed or inferred figure changed the result of this link.'; body.append(p); }
  const ul = document.createElement('ul'); ul.className = 'assump-list'; ul.setAttribute('aria-label', 'Assumed figures that moved this link');
  for (const r2 of rows) {
    const li = document.createElement('li');
    const h = document.createElement('strong'); h.textContent = `${r2.label} (${r2.flagText.split(':')[0]}): ${r2.value}`;
    const e = document.createElement('p'); e.textContent = `${r2.effect} Size: ${r2.sensitivity}.`;
    const f = document.createElement('p'); f.className = 'assump-fix'; f.textContent = `What would settle it: ${r2.fix}`;
    li.append(h, e, f); ul.append(li);
  }
  body.append(ul);
}
function renderAssumptionsThrottled(scene, link, r) {
  const now = Date.now();
  if (assumpTimer) { clearTimeout(assumpTimer); assumpTimer = null; }
  if (now - assumpAt >= 300) { assumpAt = now; renderAssumptions(scene, link, r); return; }
  assumpTimer = setTimeout(() => { assumpTimer = null; assumpAt = Date.now(); try { renderAssumptions(store.getScene(), pickActiveLink(store.getScene(), store.getSelection()), solveLink(store.getScene(), pickActiveLink(store.getScene(), store.getSelection()))); } catch { $('assump-chip').hidden = true; } }, 320);
}

function renderMode(r, link) {
  const body = $('mode-body'), line = $('mode-line');
  let m = null;
  try { m = r && link && Number.isFinite(r.inputPowerDbm) ? modeContrast(modeReport(r.inputPowerDbm, link)) : null; } catch { m = null; }
  const sig = JSON.stringify(m);
  if (body.dataset.sig === sig) return;
  body.dataset.sig = sig;
  body.replaceChildren(...(m ? m.rows : []).map((x) => {
    const d = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = x.label; dd.textContent = x.value; dd.dataset.severity = x.severity; d.append(dt, dd); return d;
  }));
  line.textContent = m ? m.line : '';
  $('mode-panel').hidden = !m;
}

function renderPaths(r, scene) {
  const body = $('paths-body');
  const rows = r ? [...pathRows(r, scene, scene.units.length), ...noisePathRows(r.noiseSources, (m) => formatLength(m, scene.units.length)), ...crowdPathRows(r, (m) => formatLength(m, scene.units.length)), ...peoplePathRows(scene, pickActiveLink(scene, store.getSelection()), (l) => solveLink(scene, l))] : [];
  $('paths-summary').textContent = `Paths (${rows.length})`;
  $('paths-len-h').textContent = `Length (${scene.units.length})`;
  const sig = JSON.stringify([rows, scene.units.length]);
  if (body.dataset.sig === sig) return;
  body.dataset.sig = sig;
  body.replaceChildren(...rows.map((x) => {
    const tr = document.createElement('tr');
    for (const [v, cls] of [[x.kind, ''], [x.length, 'num'], [x.delayNs, 'num'], [x.relDb, 'num']]) { const td = document.createElement('td'); if (cls) td.className = cls; td.textContent = String(v); tr.append(td); }
    return tr;
  }));
}

for (const cb of document.querySelectorAll('.fresnel-toggle')) cb.addEventListener('change', () => fresnelView.set(cb.checked));
fresnelView.subscribe((on) => { for (const cb of document.querySelectorAll('.fresnel-toggle')) cb.checked = on; renderResults(store.getScene()); });
function renderResults(scene) {
  const link = pickActiveLink(scene, store.getSelection());
  const status = $('r-status');
  try {
    const r = solveLink(scene, link);
    const u = scene.units;
    $('r-distance').textContent = formatLength(r.distanceM, u.length);
    $('r-rx').textContent = formatPower(r.rxPowerDbm, u.power);
    $('r-input').textContent = formatPower(r.inputPowerDbm, u.power);
    $('r-margin').textContent = formatDb(r.marginDb);
    $('r-nf').textContent = r.cascade ? formatDb(r.cascade.systemNfDb) : '-';
    $('r-floor').textContent = r.cascade ? formatPower(r.cascade.noiseFloorDbm, u.power) : '-';
    status.textContent = r.status.toUpperCase();
    status.dataset.status = r.status;
    renderWarnings(r.warnings);
    renderExtras(r, scene, link);
    renderMode(r, link);
    renderAssumptionsThrottled(scene, link, r);
    renderPaths(r, scene);
    showError(loadError);
  } catch (err) {
    for (const id of ['r-distance', 'r-rx', 'r-input', 'r-margin', 'r-nf', 'r-floor', 'r-status']) $(id).textContent = '-';
    status.dataset.status = '';
    renderWarnings([]);
    renderExtras(null);
    renderMode(null, null);
    $('assump-chip').hidden = true;
    renderPaths(null, scene);
    showError(`Could not solve link: ${err.message}`);
  }
}

function render(scene) {
  renderToolbar(scene);
  renderResults(scene);
}

let lastSaved = null;
store.subscribe((scene, info) => {
  if (info.type === 'selection') { render(scene); return; } // views redraw themselves; the readout and toolbar follow the selected link
  if (info.type === 'scene') loadError = '';
  render(scene);
  const text = serialize(scene);
  if (text !== lastSaved) {
    lastSaved = text;
    try { localStorage.setItem(STORAGE_KEY, text); } catch { /* ignore */ }
  }
});
render(store.getScene());

// ---- views (loaded lazily so the readout works even if a view fails) -------

try {
  const { mountViews } = await import('./view/index.js');
  mountViews({ planCanvas: $('plan-canvas'), sideCanvas: $('side-canvas'), store });
} catch (err) {
  console.error(err);
  showError(`Views failed to load: ${err.message}`);
}

// ---- phase 3 panels (optional modules; the app still works without them) -----

for (const [path, name, id] of [
  ['./ui/inspector.js', 'mountInspector', 'inspector'],
  ['./ui/sectionPanelsUi.js', 'mountPeoplePanel', 'people-panel'],
  ['./ui/sectionPanelsUi.js', 'mountP2pPanel', 'p2p-panel'],
  ['./view/waterfall.js', 'mountWaterfall', 'waterfall'],
  ['./view/meters.js', 'mountMeters', 'meters'],
  ['./view/mpx.js', 'mountMpx', 'mpx'],
  ['./view/diversity.js', 'mountDiversity', 'diversity'],
  ['./view/telemetry.js', 'mountTelemetry', 'telemetry'],
  ['./view/digital.js', 'mountDigital', 'digital'],
  ['./view/coverage.js', 'mountCoverage', 'coverage'],
  ['./view/imd.js', 'mountImd', 'imd'],
  ['./ui/sectionPanelsUi.js', 'mountImdForm', 'imd'],
  ['./view/timeline.js', 'mountTimeline', 'timeline'],
  ['./view/spectra.js', 'mountSpectra', 'spectra'],
]) {
  try {
    const mod = await import(path);
    mod[name]({ container: $(id), store });
  } catch (err) {
    console.error(err);
    $(id).hidden = true;
  }
}

// ---- onboarding, saved scenes, compare, help, glossary (each optional: a failure must not break the planner) ----
for (const [name, fn] of [
  ['welcome', () => mountWelcome({ container: $('welcome'), openButton: $('btn-help') })],
  ['rack', () => mountRack({ container: $('rack'), store })],
  ['venue-builder', () => mountVenueBuilder({ container: $('venue-builder') })],
  ['scenes', () => mountScenes({ container: $('scenes'), getScene: () => store.getScene(), onLoad: loadSavedScene })],
  ['compare', () => mountCompare({ container: $('compare'), store })],
  ['coordination', () => mountCoordination({ container: $('coordination'), store })],
  ['help', () => mountHelp(document)],
  ['glossary', () => mountGlossary(document.body)],
]) {
  try { fn(); } catch (err) { console.error(name, err); }
}
if (staleCleared) showStatus('Your previously saved scene could not be read, so it was discarded and the default scene is shown.', 8000);

// collapsible panels (left budgets, right inspector, bottom bar) and the focus-plot toggle
try { mountPanels(); } catch (err) { console.error('panels', err); }
try { mountBottomResize(); } catch (err) { console.error('bottom resize', err); }

// spectrum map pop-out (optional)
try {
  const { mountSpectrumMap } = await import('./view/spectrumMap.js');
  mountSpectrumMap({ button: $('btn-map'), store });
} catch (err) { console.error('spectrum map', err); $('btn-map').hidden = true; }

// coordination lab pop-out (optional)
try {
  const { mountCoordLab } = await import('./view/coordLab.js');
  mountCoordLab({ button: $('btn-lab'), store });
} catch (err) { console.error('coordination lab', err); $('btn-lab').hidden = true; }
try {
  const { mountMeasure } = await import('./view/measureDialog.js');
  mountMeasure({ button: $('btn-meas'), store });
} catch (err) { console.error('measurements', err); $('btn-meas').hidden = true; }
try {
  const { mountPalette, collectToolbarItems, collectControlItems, collectSectionItems, exampleItems } = await import('./ui/commandPalette.js');
  mountPalette({ button: $('btn-cmd'), getItems: () => [
    ...collectToolbarItems(document),
    ...collectControlItems(document),
    { id: 'cmd:btn-plan-fit', label: 'Fit all (plan view)', group: 'Command', keywords: 'zoom fit view reset', run: () => { const b = $('btn-plan-fit'); if (b) b.click(); } },
    { id: 'cmd:add-crowd', label: 'Add crowd zone', group: 'Command', keywords: 'crowd audience absorption polygon people add', run: () => { const id = addCrowd(store, newCrowdPartial(store.getScene())); if (id) store.select(id); } },
    ...collectSectionItems(document),
    ...exampleItems(EXAMPLES, (id) => { applyExample(id); }),
  ] });
} catch (err) { console.error('command palette', err); $('btn-cmd').hidden = true; }
{
  const dlg = $('scenes-dialog'), btn = $('btn-scenes');
  const close = () => { if (dlg.open) dlg.close(); };
  btn.addEventListener('click', () => { if (dlg.open) close(); else { dlg.showModal(); btn.setAttribute('aria-expanded', 'true'); } });
  $('scenes-close').addEventListener('click', close);
  dlg.addEventListener('close', () => { btn.setAttribute('aria-expanded', 'false'); btn.focus(); });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
}
try {
  const { mountCompare } = await import('./view/compareDialog.js');
  mountCompare({ button: $('btn-compare'), store });
} catch (err) { console.error('compare', err); $('btn-compare').hidden = true; }
try {
  const { mountPlanExport } = await import('./view/planExport.js');
  mountPlanExport({ button: $('btn-plan-export'), store });
} catch (err) { console.error('plan export', err); $('btn-plan-export').hidden = true; }

// venue underlay button and dialog (optional: a failure must not break the planner)
try {
  const { mountVenue } = await import('./ui/venue.js');
  await mountVenue({ button: $('btn-venue'), store });
} catch (err) { console.error('venue', err); $('btn-venue').hidden = true; }

const openHash = () => handleHash().catch((err) => { console.error(err); showError(`Could not open the link: ${err.message}`); });
openHash();
window.addEventListener('hashchange', openHash);

// Offline install: register the service worker (https or localhost only; optional, never breaks the planner).
try {
  const secure = location.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  if ('serviceWorker' in navigator && secure) {
    const reg = () => navigator.serviceWorker.register('sw.js').catch((err) => console.warn('service worker', err));
    if (document.readyState === 'complete') reg(); else window.addEventListener('load', reg);
  }
} catch (err) { console.warn('service worker', err); }

// Debug handle for the console.
window.rfPlanner = { store, squelch, history, mpx, rxState, telemetry, digital, coverage, imd };
