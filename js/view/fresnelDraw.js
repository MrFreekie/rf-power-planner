// Fresnel zone overlay (item 33): the first zone and the 60 percent zone of the active link in the plan (lens) and in the side view (ellipse).
// State is a shared toggle (the checkbox in each pane heading); drawing reads fresnelClearance from the model and never changes the budget.
// Status is also written in words next to the zone, not by colour alone.
import { fresnelClearance } from '../model/fresnel.js';
import { absolutePos } from '../model/floor.js';
import { haloText } from './util.js';

export const fresnelView = (() => {
  let on = false; const subs = new Set();
  return { get on() { return on; }, set(v) { v = !!v; if (v !== on) { on = v; for (const cb of [...subs]) cb(on); } }, subscribe(cb) { subs.add(cb); return () => subs.delete(cb); } };
})();

const cache = new WeakMap(); // scene -> Map(linkId + freq -> result)
export function fresnelFor(scene, link) {
  if (!scene || !link || !link.tx || !link.rx || !link.tx.pos || !link.rx.pos) return null;
  let m = cache.get(scene); if (!m) { m = new Map(); cache.set(scene, m); }
  const key = `${link.id}|${link.freqMHz}`;
  if (!m.has(key)) { try { m.set(key, fresnelClearance(scene, link)); } catch (e) { m.set(key, null); } }
  return m.get(key);
}

/** Every radio path of the link that has a zone of its own: [{ tag, fr }]. Receive antenna B (diversity) and each extra transmit antenna add one; tag is '' when there is only one. */
export function fresnelPathsFor(scene, link) {
  const first = fresnelFor(scene, link); if (!first) return [];
  const dv = link.rx.diversity, bPos = dv && dv.enabled !== false && dv.antennaB && dv.antennaB.pos;
  const rxs = bPos ? [{ tag: 'A', pos: link.rx.pos }, { tag: 'B', pos: { ...link.rx.pos, ...bPos } }] : [{ tag: '', pos: link.rx.pos }];
  const br = link.kind === 'iem' && Array.isArray(link.branches) && link.branches.length > 1 ? link.branches : null;
  const txs = br ? br.map((b, i) => ({ tag: b.name || `Antenna ${i + 1}`, pos: b.pos || link.tx.pos })) : [{ tag: '', pos: link.tx.pos }];
  const m = cache.get(scene), out = [];
  txs.forEach((t, i) => rxs.forEach((r, k) => {
    const tag = [t.tag, r.tag].filter(Boolean).join(' to ');
    if (!i && !k) { out.push({ tag, fr: first }); return; } // the link's own tx and rx positions
    const key = `${link.id}|${link.freqMHz}|${i}|${k}`;
    if (!m.has(key)) { try { m.set(key, fresnelClearance(scene, link, { tx: absolutePos(scene, t.pos), rx: absolutePos(scene, r.pos) })); } catch (e) { m.set(key, null); } }
    if (m.get(key)) out.push({ tag, fr: m.get(key) });
  }));
  return out;
}

export const STATUS_WORD = Object.freeze({ clear: 'CLEAR', marginal: 'MARGINAL (under 60 % clear)', blocked: 'BLOCKED' });
const statusColour = (th, s) => (s === 'blocked' ? th.fail : s === 'marginal' ? th.marginal : th.pass);

/** One-line status for the overlay label and the budget panel. */
export function fresnelSummary(fr) {
  if (!fr) return '';
  const pct = Number.isFinite(fr.minFraction) ? `${Math.round(fr.minFraction * 100)} % of the first zone clear` : 'no obstacles';
  return `${STATUS_WORD[fr.status] || fr.status}: ${pct}${fr.worst ? `, worst ${fr.worst.category}${fr.worst.name ? ` (${fr.worst.name})` : ''}` : ''}`;
}

function poly(ctx, pts, toScreen) {
  ctx.beginPath();
  pts.forEach((p, i) => { const s = toScreen(p); if (i) ctx.lineTo(s.x, s.y); else ctx.moveTo(s.x, s.y); });
  ctx.closePath();
}
function drawZones(ctx, th, fr, a, b, toScreen) {
  const col = statusColour(th, fr.status);
  ctx.save();
  ctx.fillStyle = th.blue; ctx.globalAlpha = 0.09; poly(ctx, a, toScreen); ctx.fill();
  ctx.globalAlpha = 0.12; poly(ctx, b, toScreen); ctx.fill(); ctx.globalAlpha = 1;
  ctx.lineWidth = 1.2; ctx.strokeStyle = th.blue; ctx.setLineDash([6, 4]); poly(ctx, a, toScreen); ctx.stroke(); // first zone, dashed
  ctx.setLineDash([]); ctx.lineWidth = 1.6; ctx.strokeStyle = col; poly(ctx, b, toScreen); ctx.stroke(); // 60 percent zone, solid in the status colour
  ctx.restore();
}
function label(ctx, th, paths, w, y) {
  paths.forEach(({ tag, fr }, i) => {
    const pct = Number.isFinite(fr.minFraction) ? `${Math.round(fr.minFraction * 100)} % clear` : 'no obstacles';
    const txt = `Fresnel ${tag ? `${tag} ` : ''}${({ clear: 'CLEAR', marginal: 'MARGINAL', blocked: 'BLOCKED' })[fr.status] || fr.status}: ${pct}${fr.worst ? `, ${fr.worst.category}` : ''}`;
    haloText(ctx, th, txt, w - 8, y + 14 * i, { align: 'right', px: 12, weight: '700', color: fr.status === 'clear' ? th.ink : th.warnText });
  });
  if (w >= 520) haloText(ctx, th, 'dashed: first zone, solid: 60 %', w - 8, y + 14 * paths.length, { align: 'right', px: 11, color: th.inkSoft });
}

/** labelY = baseline of the first status line (right-aligned at the canvas edge). */
export function drawFresnelPlan(ctx, th, vp, scene, link, w, labelY = 54) {
  if (!fresnelView.on) return;
  const paths = fresnelPathsFor(scene, link); if (!paths.length) return;
  for (const { fr } of paths) drawZones(ctx, th, fr, fr.geometry.plan.lens, fr.geometry.plan.lens60, (p) => vp.worldToScreen(p.x, p.y));
  label(ctx, th, paths, w, labelY);
}

/** geom = side view geometry (iem, D, sOf, ...): the slice axis s runs from the stationary antenna (Rx for a mic, Tx for an IEM). Other paths are projected onto it with sOf. */
export function drawFresnelSide(ctx, th, vp, scene, link, geom, w) {
  if (!fresnelView.on) return;
  const paths = fresnelPathsFor(scene, link); if (!paths.length) return;
  for (const { fr } of paths) {
    const L = fr.geometry.side.lengthM;
    const s0 = geom.sOf ? geom.sOf(fr.geometry.A) : geom.iem ? 0 : L, s1 = geom.sOf ? geom.sOf(fr.geometry.B) : geom.iem ? L : 0;
    const sOf = (u) => s0 + (L > 1e-9 ? (u / L) * (s1 - s0) : u);
    drawZones(ctx, th, fr, fr.geometry.side.ellipse, fr.geometry.side.ellipse60, (p) => vp.worldToScreen(sOf(p.u), -p.z));
  }
  label(ctx, th, paths, w, 34);
}
