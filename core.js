// Pure logic for the Go/No-Go trainer: no DOM, no audio, no camera.
// Imported by app.js and by the node tests in ../test.

export const CFG = {
  goRatio: 0.75,
  blocks: 3,
  blockSec: 120,
  restSec: 60,
  baselineReps: 10,
  fpMin: 2, fpMax: 6, fpMean: 1.5,   // foreperiod: 2 s + exponential, truncated at 6 s (near-flat hazard)
  prepGapMin: 0.3, prepGapMax: 1.2,  // prep tone -> cue
  prepSeenSec: 0.6,                  // camera must see the prep start within this
  stepDown: 10, stepUp: 40,          // ms; converges on 80% on time
  capOver: 100,                      // deadline never looser than baseline + 100 ms
  startFactor: 1.15,                 // first-ever deadline = baseline x 1.15
  floorFactor: 0.7,                  // and never tighter than baseline x 0.7
  slowLimit: 40,                     // ms; session median Go time over the median of your last 3 sessions -> flagged
  moveLimit: 30,                     // ms; median arm movement time over the baseline's -> flagged
  refSessions: 3,                    // sessions in the slowing reference
  abortPct: 0.2,                     // share of block Go cues that turn into ABORT, when aborts are on
  abortStart: 150, abortStep: 15, abortMin: 60,  // ms after Go; +step when you stop, -step when you hit through
  gateNogo: 8, gateMin: 4, gateHeld: 0.7,   // deadline tightens only if >= 70% of the last 8 No-Go were held
  warmReps: 8, warmSkip: 2,          // all-Go extension block at the start of every session; first 2 are warm-up
  deckSize: 20, nogoRun: 2,          // cues are dealt from a shuffled deck of 20 with the exact Go share; at most 2 No-Go in a row
  anticipateMs: 100,                 // a hit sooner than this after the cue was guessed
  hitHz: 2500,                       // hit band starts here (high-pass cutoff)
  hitSens: 3,                        // 1 (strict) .. 5 (most sensitive): scales the hit-vs-noise margins
};

export const TESTS = {
  arm:        { label: 'Arm only',             sub: 'Direct extension, feet planted', prep: false, lunge: false },
  dis:        { label: 'Disengage + extend',   sub: 'Feet planted',                   prep: false, lunge: false },
  prep_arm:   { label: 'Prep + arm',           sub: 'Prep tone, prep, then the cue',  prep: true,  lunge: false },
  lunge:      { label: 'Advance-lunge',        sub: 'Arm before foot',                prep: false, lunge: true },
  prep_lunge: { label: 'Prep + advance-lunge', sub: 'Prep, then advance-lunge',       prep: true,  lunge: true },
};

export const PREPS = ['Octave feint', 'Beat in 6', 'Step, arm still', 'Half-lunge'];

export function foreperiod(rand = Math.random) {
  for (;;) {
    const t = CFG.fpMin - CFG.fpMean * Math.log(1 - rand());
    if (t <= CFG.fpMax) return t;
  }
}

// Block cues come from a shuffled deck, not independent coin flips: every 20 cues hold exactly
// round(20 x No-Go share) No-Go, so a block can never run short of them. A new deck is dealt each block.
// putBack returns a cue that was never shown (hit before the cue) to a random place in the deck.
export function cueDeck(goRatio, rand = Math.random, size = CFG.deckSize, maxRun = CFG.nogoRun) {
  const nNogo = Math.round(size * (1 - goRatio));
  let deck = [], tail = 0;   // tail: No-Go dealt in a row so far, so a run cannot continue across decks
  const runOk = d => { let run = tail; for (const c of d) { run = c === 'nogo' ? run + 1 : 0; if (run > maxRun) return false; } return true; };
  const fill = () => {
    for (let tries = 0; ; tries++) {
      const d = Array.from({ length: size }, (_, i) => i < nNogo ? 'nogo' : 'go');
      for (let i = d.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [d[i], d[j]] = [d[j], d[i]]; }
      if (runOk(d) || tries >= 200) { deck = d; return; }
    }
  };
  return {
    next() { if (!deck.length) fill(); const c = deck.shift(); tail = c === 'nogo' ? tail + 1 : 0; return c; },
    putBack(c) { deck.splice(Math.floor(rand() * (deck.length + 1)), 0, c); },
    get left() { return deck.length; },
  };
}

export function uniform(a, b, rand = Math.random) { return a + (b - a) * rand(); }

export function median(a) {
  const v = a.filter(x => Number.isFinite(x)).sort((x, y) => x - y);
  if (!v.length) return NaN;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

export function quantile(a, q) {
  const v = a.filter(x => Number.isFinite(x)).sort((x, y) => x - y);
  if (!v.length) return NaN;
  return v[Math.min(v.length - 1, Math.floor(q * v.length))];
}

export function meanSd(a) {
  const n = a.length;
  if (!n) return { mean: 0, sd: 0 };
  const mean = a.reduce((s, x) => s + x, 0) / n;
  const sd = Math.sqrt(a.reduce((s, x) => s + (x - mean) ** 2, 0) / n);
  return { mean, sd };
}

export function initialDeadline(baseline, saved) {
  const cap = baseline + CFG.capOver;
  const floor = baseline * CFG.floorFactor;
  const d = Number.isFinite(saved) ? saved : Math.round(baseline * CFG.startFactor);
  return Math.round(Math.min(cap, Math.max(floor, d)));
}

export function nextDeadline(d, onTime, baseline) {
  const n = onTime ? d - CFG.stepDown : d + CFG.stepUp;
  return Math.round(Math.min(baseline + CFG.capOver, Math.max(baseline * CFG.floorFactor, n)));
}

// Hit threshold between the quietest target hit and the loudest lunge landing
// (or a noise-based floor for arm-only tests). Values are high-band peak power.
// Margin multiplier for a sensitivity setting: 3 = 1 (quietest hit >= 12x noise), 5 = 0.35 (>= 4x), 6 = 0.2 (>= 2.4x).
export const hitMargin = s => [2, 1.4, 1, 0.6, 0.35, 0.2][Math.min(6, Math.max(1, Math.round(s))) - 1];

export function hitThreshold(hitPeaks, landPeaks, noise, cueLeak = 0, m = 1) {
  if (hitPeaks.length < 3) return { ok: false, why: 'too few hits heard' };
  const hmin = Math.min(...hitPeaks);
  const floor = Math.max(noise * 6 * m, cueLeak * 3 * m);
  const lmax = landPeaks.length ? Math.max(...landPeaks, floor) : floor;
  const ratio = Math.round(hmin / noise);
  if (hmin < lmax * 2) return { ok: false, ratio, quiet: !landPeaks.length || Math.max(...landPeaks) < floor,
    why: landPeaks.length && Math.max(...landPeaks) >= floor ? 'landings as loud as hits' : 'hits too quiet' };
  return { ok: true, ratio, thr: Math.sqrt(hmin * lmax) };
}

// First time a series crosses thr and stays over it for `hold` consecutive samples.
// series: arrays t[], v[] (same length, t ascending)
export function onset(t, v, thr, t0, t1, hold = 2) {
  let run = 0;
  for (let i = 0; i < t.length; i++) {
    if (t[i] < t0) continue;
    if (t[i] > t1) break;
    if (v[i] > thr) { run++; if (run >= hold) return t[i - hold + 1]; } else run = 0;
  }
  return null;
}

export function anyOver(t, v, thr, t0, t1) {
  for (let i = 0; i < t.length; i++) if (t[i] >= t0 && t[i] <= t1 && v[i] > thr) return true;
  return false;
}

// Hits = upward crossings of thr in a peak-power series, with a refractory period.
export function crossings(t, v, thr, t0, t1, refractory = 0.12, ignore = []) {
  const out = [];
  let last = -Infinity, prevOver = false;
  for (let i = 0; i < t.length; i++) {
    if (t[i] < t0 || t[i] > t1) { prevOver = false; continue; }
    const over = v[i] > thr && !ignore.some(([a, b]) => t[i] >= a && t[i] <= b);
    if (over && !prevOver && t[i] - last >= refractory) { out.push(t[i]); last = t[i]; }
    prevOver = over;
  }
  return out;
}

export function peakIn(t, v, t0, t1) {
  let m = 0;
  for (let i = 0; i < t.length; i++) if (t[i] >= t0 && t[i] <= t1 && v[i] > m) m = v[i];
  return m;
}

// Choose a zone (cell bounding box) from per-cell motion scores.
// score: Float32Array gw*gh (motion during the action minus still noise).
// rows limits the search to [r0, r1) rows. Returns {c0,r0,c1,r1} inclusive-exclusive, or null.
export function pickZone(score, gw, gh, { r0 = 0, r1 = gh, exclude = null, frac = 0.35, pad = 1 } = {}) {
  let best = -1, bi = -1;
  const inEx = (c, r) => exclude && c >= exclude.c0 && c < exclude.c1 && r >= exclude.r0 && r < exclude.r1;
  for (let r = r0; r < r1; r++) for (let c = 0; c < gw; c++) {
    const s = score[r * gw + c];
    if (!inEx(c, r) && s > best) { best = s; bi = r * gw + c; }
  }
  if (bi < 0 || best <= 0) return null;
  const lim = best * frac;
  const seen = new Uint8Array(gw * gh);
  const stack = [bi];
  seen[bi] = 1;
  let c0 = gw, c1 = -1, rr0 = gh, rr1 = -1, n = 0;
  while (stack.length) {
    const i = stack.pop();
    const c = i % gw, r = (i / gw) | 0;
    n++;
    c0 = Math.min(c0, c); c1 = Math.max(c1, c); rr0 = Math.min(rr0, r); rr1 = Math.max(rr1, r);
    for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
      const nc = c + dc, nr = r + dr;
      if (nc < 0 || nc >= gw || nr < r0 || nr >= r1) continue;
      const j = nr * gw + nc;
      if (seen[j] || inEx(nc, nr) || score[j] < lim) continue;
      seen[j] = 1;
      stack.push(j);
    }
  }
  return {
    c0: Math.max(0, c0 - pad), c1: Math.min(gw, c1 + 1 + pad),
    r0: Math.max(r0, rr0 - pad), r1: Math.min(r1, rr1 + 1 + pad), cells: n,
  };
}

export function zoneMean(cells, gw, z) {
  let s = 0, n = 0;
  for (let r = z.r0; r < z.r1; r++) for (let c = z.c0; c < z.c1; c++) { s += cells[r * gw + c]; n++; }
  return n ? s / n : 0;
}

// Score a Go rep. All times in seconds on one timeline; returns ms values.
export function scoreGo({ cueT, hitT, deadline }) {
  if (hitT == null) return { result: deadline == null ? 'miss' : 'late', rt: null, onTime: false };
  const rt = Math.round((hitT - cueT) * 1000);
  if (rt < CFG.anticipateMs) return { result: 'false', why: 'guessed', rt, onTime: false };
  if (deadline == null) return { result: 'ok', rt, onTime: true };
  return rt <= deadline ? { result: 'ontime', rt, onTime: true } : { result: 'late', rt, onTime: false };
}

// Every block rep falls in exactly one outcome (cue | response).
export const OUTCOMES = {
  go_ontime: 'Go on time', go_late: 'Go late', go_miss: 'Missed (no move)', go_unheard: 'Not heard (void)', go_guess: 'Guessed (<100 ms)',
  ng_held: 'Held', ng_twitch: 'Twitch', ng_hit: 'Hit on No-Go',
  ab_stopped: 'Abort stopped', ab_through: 'Hit through abort', ab_beat: 'Too quick for abort',
  early: 'Early (before cue)',
};
export function outcome(r) {
  if (r.result === 'early') return 'early';
  if (r.cue === 'abort') return r.result === 'stopped' ? 'ab_stopped' : r.result === 'beat' ? 'ab_beat' : 'ab_through';
  if (r.cue === 'nogo') return r.result === 'correct' ? 'ng_held' : r.why === 'arm moved' ? 'ng_twitch' : 'ng_hit';
  if (r.result === 'ontime' || r.result === 'ok') return 'go_ontime';
  if (r.why === 'hit not heard') return 'go_unheard';
  if (r.result === 'false') return 'go_guess';
  return r.rt != null ? 'go_late' : 'go_miss';
}
export function outcomeCounts(reps) {
  const c = Object.fromEntries(Object.keys(OUTCOMES).map(k => [k, 0]));
  for (const r of reps) if (r.phase === 'block') c[outcome(r)]++;
  c.goN = c.go_ontime + c.go_late + c.go_miss + c.go_guess;   // unheard are void: left out
  c.ngN = c.ng_held + c.ng_twitch + c.ng_hit;
  c.abN = c.ab_stopped + c.ab_through;
  return c;
}

export function summarize(reps, baseline) {
  const go = reps.filter(r => r.cue === 'go' && r.phase === 'block' && r.result !== 'void');
  const nogo = reps.filter(r => r.cue === 'nogo' && r.phase === 'block');
  const early = reps.filter(r => r.phase === 'block' && r.result === 'early').length;
  const goRt = go.filter(r => r.rt != null && r.result !== 'false').map(r => r.rt);
  const med = median(goRt);
  const lunge = go.filter(r => r.armMs != null && r.footMs != null);
  const s = {
    goN: go.length,
    onTime: go.filter(r => r.result === 'ontime').length,
    late: go.filter(r => r.result === 'late').length,
    goFalse: go.filter(r => r.result === 'false').length,
    nogoN: nogo.length,
    nogoOk: nogo.filter(r => r.result === 'correct').length,
    nogoFalse: nogo.filter(r => r.result === 'false').length,
    early,
    voids: reps.filter(r => r.phase === 'block' && r.result === 'void' && r.why !== 'hit not heard').length,
    unheard: reps.filter(r => r.phase === 'block' && r.why === 'hit not heard').length,
    abortN: reps.filter(r => r.phase === 'block' && r.cue === 'abort' && r.result !== 'beat').length,
    abortOk: reps.filter(r => r.phase === 'block' && r.cue === 'abort' && r.result === 'stopped').length,
    abortBeat: reps.filter(r => r.phase === 'block' && r.cue === 'abort' && r.result === 'beat').length,
    medianGo: Number.isFinite(med) ? Math.round(med) : null,
    medianStart: Math.round(median(go.map(r => r.armMs))) || null,
    medianMove: Math.round(median(go.filter(r => r.rt != null && r.armMs != null && r.result !== 'false').map(r => r.rt - r.armMs))) || null,
    armFirst: lunge.filter(r => r.armMs < r.footMs).length,
    armFirstN: lunge.length,
  };
  s.decision = s.medianGo != null && baseline ? s.medianGo - baseline : null;
  s.oc = outcomeCounts(reps);
  return s;
}

// Slowing verdict. Decision cost (Go/No-Go median minus all-Go baseline) is reported, never flagged:
// it is the price of choosing, and training should shrink it. Flags: Go time over your own recent
// sessions on the same test and Go ratio, or arm movement slower than in the baseline.
// prior: earlier unflagged sessions, oldest first, each with medianGo.
export function judge(s, { baseMove = null, prior = [], today = null } = {}) {
  if (today && today.rt != null && s.medianGo != null) s.decision = s.medianGo - today.rt;
  if (today && today.move != null) baseMove = today.move;
  const ref = prior.slice(-CFG.refSessions).map(p => p.medianGo).filter(Number.isFinite);
  s.ref = ref.length >= CFG.refSessions ? Math.round(median(ref)) : null;
  s.trend = s.ref != null && s.medianGo != null ? s.medianGo - s.ref : null;
  s.moveSlow = baseMove != null && s.medianMove != null ? s.medianMove - baseMove : null;
  s.flagReason = s.trend != null && s.trend > CFG.slowLimit ? 'slower than your last sessions'
    : s.moveSlow != null && s.moveSlow > CFG.moveLimit ? `arm movement slower than ${today && today.move != null ? "today's extensions" : 'baseline'}` : '';
  s.flagged = !!s.flagReason;
  s.v = 2;
  return s;
}

// Today's all-Go reference from extension-block reps (warm-up reps dropped).
export function todayRef(reps) {
  const ok = reps.filter(r => r.result === 'ok' && r.rt != null).slice(CFG.warmSkip);
  const rt = median(ok.map(r => r.rt));
  const mv = ok.filter(r => r.armMs != null).map(r => r.rt - r.armMs);
  return { rt: Number.isFinite(rt) ? Math.round(rt) : null, move: mv.length >= 3 ? Math.round(median(mv)) : null, n: ok.length };
}

// Deadline may tighten only while No-Go is being held: last gateNogo No-Go reps, at least gateMin of them.
export function nogoGateOk(reps) {
  const ng = reps.filter(r => r.phase === 'block' && r.cue === 'nogo').slice(-CFG.gateNogo);
  if (ng.length < CFG.gateMin) return true;
  return ng.filter(r => r.result === 'correct').length / ng.length >= CFG.gateHeld;
}

export function toCsv(rows) {
  const cols = ['time', 'position', 'test', 'prep', 'phase', 'block', 'cue', 'result', 'why', 'rt_ms', 'arm_ms', 'foot_ms', 'deadline_ms', 'sensitivity', 'noise_x_thr', 'peak_x_thr', 'sounds', 'abort_ms', 'hit_hz', 'arm_pre_ms', 'anticipated'];
  const keys = ['ts', 'pos', 'test', 'prepAction', 'phase', 'block', 'cue', 'result', 'why', 'rt', 'armMs', 'footMs', 'deadline', 'sens', 'noiseX', 'peakX', 'sounds', 'abortMs', 'hitHz', 'armPreMs', 'anticip'];
  const esc = x => (x == null ? '' : /[",\n]/.test(String(x)) ? '"' + String(x).replace(/"/g, '""') + '"' : String(x));
  return [cols.join(',')].concat(rows.map(r => keys.map(k => esc(r[k])).join(','))).join('\n') + '\n';
}
