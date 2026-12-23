import {
  CFG, TESTS, PREPS, foreperiod, uniform, median, quantile, meanSd, initialDeadline, nextDeadline,
  hitThreshold, hitMargin, judge, todayRef, nogoGateOk, outcomeCounts, onset, anyOver, crossings, peakIn, pickZone, zoneMean, scoreGo, summarize, toCsv, cueDeck,
} from './core.js';

const $ = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- storage ----------
const LS = 'gng.v1';
const APP_VERSION = 'v13';
let micNode = null;
const setHitBand = () => { if (micNode) micNode.port.postMessage({ f0: CFG.hitHz }); };
let db;
try { db = JSON.parse(localStorage.getItem(LS)) || {}; } catch { db = {}; }
db.settings = Object.assign({ pos: 'front', test: 'arm', prepAction: PREPS[0], nogo: 'hold', sideCam: 'user', histPos: 'front' }, db.settings);
db.keys = db.keys || {};
db.reps = db.reps || [];
db.sessions = db.sessions || [];
const S = db.settings;
const DEFAULTS = { ...CFG };
const EDIT = [
  ['goRatio', 'Go ratio', 0.5, 0.9, 0.05, v => Math.round(v * 100) + '%', 'Share of cues that are Go'],
  ['blocks', 'Blocks', 1, 6, 1, v => String(v), 'Per session'],
  ['blockSec', 'Block length', 60, 300, 30, v => `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}`, 'Minutes of reps per block'],
  ['restSec', 'Rest', 30, 180, 15, v => v + ' s', 'Between blocks'],
  ['baselineReps', 'Baseline reps', 6, 20, 2, v => String(v), 'All-Go reps when measuring a baseline'],
  ['fpMin', 'Shortest wait', 1, 4, 0.5, v => v + ' s', 'Before a cue'],
  ['fpMax', 'Longest wait', 3, 8, 0.5, v => v + ' s', 'Before a cue'],
  ['hitHz', 'Hit band from', 1000, 4000, 500, v => (v / 1000) + ' kHz', 'Sounds below this are ignored. Lower catches dull hits but lets in landings and voices. A change means a new set-up'],
  ['hitSens', 'Hit sensitivity', 1, 6, 1, v => ['Low', 'Lower', 'Normal', 'High', 'Higher', 'Max'][v - 1], 'Raise if hits are missed. Takes effect at the next Recalibrate'],
  ['abortPct', 'Abort share', 0.05, 0.5, 0.05, v => Math.round(v * 100) + '% of Go', 'When Aborts are on (setup screen): Go cues that turn into a red ABORT'],
  ['abortMs', 'Abort delay', 60, 400, 10, v => v + ' ms', 'This test: ABORT this long after GO. Then adapts: +15 ms after each stop, −15 after each hit through'],
  ['slowLimit', 'Slowing limit', 20, 100, 10, v => '+' + v + ' ms', 'Go time over your last 3 sessions: session flagged, deadline gain discarded'],
];
S.cfg = S.cfg || {};
if (!S.cfgV2) { delete S.cfg.slowLimit; S.cfgV2 = true; }
if (S.aborts == null) { S.aborts = S.cfg.abortPct > 0; if (!(S.cfg.abortPct > 0)) delete S.cfg.abortPct; }
// Abort delay lives per test (it adapts); everything else in EDIT is global CFG.
const abortMsNow = () => (db.keys[`${S.pos}|${S.test}`] || {}).abortMs || CFG.abortStart;
const cfgVal = k => (k === 'abortMs' ? abortMsNow() : CFG[k]);
for (const [k] of EDIT) if (k !== 'abortMs' && Number.isFinite(S.cfg[k])) CFG[k] = S.cfg[k];
const save = () => localStorage.setItem(LS, JSON.stringify(db));
const keyOf = () => `${S.pos}|${S.test}`;

// ---------- setup screen ----------
function show(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('on', s.id === id));
  window.scrollTo(0, 0);
}

function buildSetup() {
  $('testList').innerHTML = Object.entries(TESTS).map(([k, t]) =>
    `<button data-test="${k}"><span class="dot"></span><span><span class="nm">${t.label}</span><span class="sb">${t.sub}</span></span></button>`).join('');
  $('prepSeg').innerHTML = PREPS.map(p => `<button data-v="${p}">${p}</button>`).join('');
  document.querySelectorAll('.seg[data-key]').forEach(seg => seg.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    S[seg.dataset.key] = b.dataset.v; save(); renderSetup(); if (seg.dataset.key === 'histPos') renderHistory();
  }));
  $('testList').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    S.test = b.dataset.test; save(); renderSetup();
  });
}

function renderSetup() {
  document.querySelectorAll('.seg[data-key]').forEach(seg =>
    seg.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(S[seg.dataset.key] === b.dataset.v))));
  $('testList').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.test === S.test)));
  const T = TESTS[S.test];
  $('prepBox').style.display = T.prep ? 'flex' : 'none';
  $('camBox').style.display = S.pos === 'side' ? 'flex' : 'none';
  $('posNote').textContent = S.pos === 'front'
    ? 'Phone beside the target, screen facing you. The screen flashes the cue.'
    : 'Phone 3 m to either side, square to your line, hip height, landscape. Tones for cues, spoken feedback.';
  const k = db.keys[keyOf()];
  $('cfgLine').textContent = `${Math.round(CFG.goRatio * 100)}% Go · ${CFG.blocks} × ${EDIT[2][5](CFG.blockSec)} · rest ${CFG.restSec} s`;
  const c = db.cal && db.cal[S.pos];
  const cOk = c && (!T.lunge || c.lunge);
  $('calLab').textContent = `Set-up · ${S.pos}`;
  $('calInfo').textContent = cOk ? `saved ${new Date(c.ts).toLocaleDateString()}${c.lunge ? '' : ' · arm tests'}` : c ? 'needed: lunge tests need the foot zone' : 'needed: none saved';
  $('calTog').setAttribute('aria-pressed', String(!!S.forceCal || !cOk));
  $('calTog').disabled = !cOk;
  $('calTog').textContent = cOk ? 'Recalibrate' : 'Needed';
  $('baseInfo').textContent = k && k.baseline ? `${k.baseline} ms · ${k.baselineTs ? new Date(k.baselineTs).toLocaleDateString() : 'saved'}` : 'needed: none for this test';
  $('baseTog').setAttribute('aria-pressed', String(!!S.forceBase || !(k && k.baseline)));
  $('baseTog').disabled = !(k && k.baseline);
  $('baseTog').textContent = k && k.baseline ? 'New baseline' : 'Needed';
  $('abortTog').setAttribute('aria-pressed', String(!!S.aborts));
  $('abortTog').textContent = S.aborts ? 'Aborts on' : 'Add aborts';
  $('abortInfo').textContent = S.aborts ? `${Math.round(CFG.abortPct * 100)}% of Go · ABORT ${abortMsNow()} ms after GO (this test)` : 'off: red ABORT after some Go cues';
  $('dlNow').textContent = k && k.deadline ? `${k.deadline} ms (last saved)` : 'set by baseline';
  const last = db.sessions.filter(s => s.pos === S.pos && s.test === S.test).pop();
  $('lastLine').textContent = last
    ? `Last: ${new Date(last.ts).toLocaleDateString()} · Go ${pct(last.onTime, last.goN)} · No-Go ${pct(last.nogoOk, last.nogoN)} · decision cost ${sgn(last.decision ?? last.slowing)} ms${last.v === 2 && last.flagged ? " (flagged)" : ""}`
    : 'No sessions yet for this position and test.';
}
const pct = (a, b) => (b ? Math.round(100 * a / b) + '%' : '–');
const sgn = x => (x == null ? '–' : (x > 0 ? '+' : '') + x);

// ---------- audio ----------
let ac = null, micStream = null;
const A = { t: [], hp: [], full: [] };
const micNow = () => (A.t.length ? A.t[A.t.length - 1] : 0);

async function startAudio() {
  if (ac) { await ac.resume(); return; }
  ac = new AudioContext({ latencyHint: 'interactive' });
  await ac.audioWorklet.addModule('worklet.js');
  micStream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  const src = ac.createMediaStreamSource(micStream);
  const node = micNode = new AudioWorkletNode(ac, 'mic-processor');
  setHitBand();
  node.port.onmessage = e => {
    const b = e.data;
    const muteHp = speechMuted();
    for (let i = 0; i < b.length; i += 3) { A.t.push(b[i]); A.hp.push(muteHp ? 0 : b[i + 1]); A.full.push(b[i + 2]); }
    if (A.t.length > 40000) { const k = A.t.length - 30000; A.t.splice(0, k); A.hp.splice(0, k); A.full.splice(0, k); }
  };
  const mute = ac.createGain(); mute.gain.value = 0;
  src.connect(node).connect(mute).connect(ac.destination);
  await ac.resume();
}

function tone(freq, dur, at, vol = 0.7) {
  const o = ac.createOscillator(), g = ac.createGain();
  o.type = 'sine'; o.frequency.value = freq;
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(vol, at + 0.004);
  g.gain.setValueAtTime(vol, at + dur - 0.01);
  g.gain.linearRampToValueAtTime(0, at + dur);
  o.connect(g).connect(ac.destination);
  o.start(at); o.stop(at + dur + 0.02);
}
// Go high, No-Go low, prep a double click; all under 1 kHz so the hit band ignores them.
function playCue(kind) { return playAt(kind, ac.currentTime + 0.04); }
function playAt(kind, at) {
  if (kind === 'prep') { tone(660, 0.05, at); tone(660, 0.05, at + 0.09); }
  else if (kind === 'abort') { tone(300, 0.05, at); tone(300, 0.05, at + 0.07); tone(300, 0.05, at + 0.14); }
  else tone(kind === 'go' ? 880 : 440, 0.15, at);
  return at;
}

// performance.now() (ms) -> AudioContext time of the sample being heard at that moment.
function perfToCtx(p) {
  const o = ac.getOutputTimestamp ? ac.getOutputTimestamp() : null;
  if (o && o.performanceTime > 0) return o.contextTime + (p - o.performanceTime) / 1000;
  return ac.currentTime - (ac.outputLatency || ac.baseLatency || 0) + (p - performance.now()) / 1000;
}
const nowPres = () => perfToCtx(performance.now());

// ---------- camera ----------
const CAM = { W: 128, H: 72, gw: 32, gh: 18, frames: [], prev: null, stream: null, facing: null };
let cvs, cx;

async function startCamera(facing) {
  if (CAM.stream && CAM.facing === facing) return;
  if (CAM.stream) CAM.stream.getTracks().forEach(t => t.stop());
  CAM.stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: facing }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 60 } },
  });
  CAM.facing = facing;
  const v = $('vid');
  v.srcObject = CAM.stream;
  await v.play();
  const vw = v.videoWidth || 640, vh = v.videoHeight || 480;
  CAM.H = Math.max(8, Math.round(CAM.W * vh / vw / 4) * 4);
  CAM.gh = CAM.H / 4;
  cvs = document.createElement('canvas'); cvs.width = CAM.W; cvs.height = CAM.H;
  cx = cvs.getContext('2d', { willReadFrequently: true });
  CAM.prev = null; CAM.frames = [];
  const next = () => ('requestVideoFrameCallback' in v ? v.requestVideoFrameCallback(onFrame) : requestAnimationFrame(t => onFrame(t, {})));
  function onFrame(now, meta) {
    if (!CAM.stream) return;
    cx.drawImage(v, 0, 0, CAM.W, CAM.H);
    const d = cx.getImageData(0, 0, CAM.W, CAM.H).data;
    const n = CAM.W * CAM.H, g = new Uint8Array(n);
    for (let i = 0; i < n; i++) g[i] = (d[4 * i] * 77 + d[4 * i + 1] * 150 + d[4 * i + 2] * 29) >> 8;
    if (CAM.prev && ac) {
      const cells = new Float32Array(CAM.gw * CAM.gh);
      for (let y = 0; y < CAM.H; y++) {
        const row = (y >> 2) * CAM.gw;
        for (let x = 0; x < CAM.W; x++) { const i = y * CAM.W + x; cells[row + (x >> 2)] += Math.abs(g[i] - CAM.prev[i]); }
      }
      for (let i = 0; i < cells.length; i++) cells[i] /= 16;
      const t = perfToCtx(meta && meta.captureTime ? meta.captureTime : now);
      CAM.frames.push({ t, cells });
      while (CAM.frames.length && CAM.frames[0].t < t - 15) CAM.frames.shift();
    }
    CAM.prev = g;
    next();
  }
  next();
}

function stopMedia() {
  if (CAM.stream) CAM.stream.getTracks().forEach(t => t.stop());
  CAM.stream = null; CAM.facing = null;
  if (micStream) micStream.getTracks().forEach(t => t.stop());
  if (ac) ac.close();
  ac = null; micStream = null; A.t = []; A.hp = []; A.full = [];
}

const ALL = () => ({ c0: 0, c1: CAM.gw, r0: 0, r1: CAM.gh });
function series(z, t0, t1) {
  const t = [], v = [];
  for (const f of CAM.frames) if (f.t >= t0 && f.t <= t1) { t.push(f.t); v.push(zoneMean(f.cells, CAM.gw, z)); }
  return { t, v };
}
function zoneThr(z, stillFrames) {
  const v = stillFrames.map(f => zoneMean(f.cells, CAM.gw, z));
  const { mean, sd } = meanSd(v);
  return mean + Math.max(6 * sd, 2);
}
function zoneOnset(z, thr, t0, t1) { const s = series(z, t0 - 0.2, t1); return onset(s.t, s.v, thr, t0, t1); }

function drawZones() {
  const v = $('vid'), o = $('ovl');
  o.width = v.clientWidth; o.height = v.clientHeight;
  const g = o.getContext('2d');
  g.clearRect(0, 0, o.width, o.height);
  const sx = o.width / CAM.gw, sy = o.height / CAM.gh;
  const box = (z, col, lab) => {
    if (!z) return;
    g.setLineDash([8, 6]); g.lineWidth = 3; g.strokeStyle = col;
    g.strokeRect(z.c0 * sx, z.r0 * sy, (z.c1 - z.c0) * sx, (z.r1 - z.r0) * sy);
    g.fillStyle = col; g.font = 'bold 14px system-ui'; g.fillText(lab, z.c0 * sx + 4, z.r0 * sy - 5 > 12 ? z.r0 * sy - 5 : z.r0 * sy + 16);
  };
  box(CAL.arm, '#FF9F2E', 'ARM');
  box(CAL.foot, '#F2F4F7', 'FOOT');
}

// ---------- speech ----------
// The app's own voice must not count as a hit: the hit band is muted while it speaks and for 0.5 s after
// (plus the speaker-to-mic round trip).
const SPK = { active: 0, until: 0 };
const speechMuted = () => SPK.active > 0 || performance.now() < SPK.until;
function speak(text) {
  return new Promise(res => {
    if (!('speechSynthesis' in window)) return res();
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.1;
    let done = false;
    SPK.active++;
    const fin = () => {
      if (done) return;
      done = true;
      SPK.active = Math.max(0, SPK.active - 1);
      SPK.until = Math.max(SPK.until, performance.now() + 500 + ((CAL && CAL.L) || 0.1) * 1000);
      setTimeout(res, 250);
    };
    u.onend = fin; u.onerror = fin;
    speechSynthesis.speak(u);
    setTimeout(fin, 1200 + text.length * 80);
  });
}

// ---------- run control ----------
const ABORT = new Error('abort'), SKIP = new Error('skip');
let deck = null;   // this block's cue deck (cueDeck in core.js)
let run = { abort: false, paused: false, active: false };

async function tick(ms = 20) {
  await sleep(ms);
  if (run.abort) throw ABORT;
  if (run.paused) { await waitResume(); throw SKIP; }
}
async function waitMic(t) { while (micNow() < t) await tick(15); }

function pause() {
  if (!run.active || run.paused) return;
  run.paused = true;
  $('ovTitle').textContent = 'Paused';
  $('ovText').textContent = 'Resume here, or make 3 quick hits on the target.';
  $('overlay').classList.add('on');
  speak('Paused. Three quick hits to resume.');
}
async function waitResume() {
  const m0 = micNow();
  while (run.paused) {
    await sleep(100);
    if (run.abort) throw ABORT;
    if (run.recal) {
      run.recal = false; run.paused = false;
      $('overlay').classList.remove('on'); $('splash').classList.remove('on');
      S.forceCal = true;
      $('calCancel').textContent = 'End session';
      await prepare();
      show('run');
      break;
    }
    if (CAL.thr && !run.inCfg) {
      const h = crossings(A.t, A.hp, CAL.thr, Math.max(m0 + 2.5, micNow() - 1.5), micNow());
      if (h.length >= 3) { run.paused = false; $('overlay').classList.remove('on'); }
    }
  }
  $('overlay').classList.remove('on');
  await speak('Resuming');
  await sleep(1500);
}
// 3 quick hits within 1.2 s of the first -> pause. Returns true if it paused.
async function tripleHit(firstMic) {
  const end = firstMic + 1.2;
  while (micNow() < end) { await sleep(20); if (run.abort) throw ABORT; }
  return crossings(A.t, A.hp, CAL.thr, firstMic - 0.01, end).length >= 3;
}

// ---------- calibration ----------
let CAL = {};

function calUi(step, hint = '', status = '') {
  $('calStep').textContent = step; $('calHint').textContent = hint; $('calStatus').textContent = status;
}
function dots(n, k) { $('calDots').innerHTML = Array.from({ length: n }, (_, i) => `<span class="${i < k ? 'f' : ''}"></span>`).join(''); }

function hintGuard() {
  return S.pos === 'side' ? 'Phone 3 m to your side, square to your line. Back foot and target in frame.' : 'Phone beside the target, screen facing you.';
}

async function takeGuard() {
  for (let s = 10; s > 0; s--) {
    calUi('Take guard', hintGuard(), `${s} s`);
    if (s === 10) speak('Take guard. Ten seconds.');
    if (s === 3) speak('Hold still');
    await tick(1000);
  }
}

// Background noise (mic + camera). Run every session: light and room noise change.
async function measureStill() {
  calUi('Hold still', 'Measuring background noise and camera noise.');
  const p0 = nowPres(), m0 = micNow();
  await tick(3000);
  const p1 = nowPres(), m1 = micNow();
  const idx = A.t.map((t, i) => (t >= m0 && t <= m1 ? i : -1)).filter(i => i >= 0);
  CAL.noiseHp = quantile(idx.map(i => A.hp[i]), 0.95) || 1e-9;
  CAL.noiseFull = quantile(idx.map(i => A.full[i]), 0.95) || 1e-9;
  CAL.still = CAM.frames.filter(f => f.t >= p0 && f.t <= p1);
  if (CAL.still.length < 20) throw new Error('Camera gave too few frames. Check that camera access is allowed.');
  const stillMean = new Float32Array(CAM.gw * CAM.gh);
  for (const f of CAL.still) for (let i = 0; i < stillMean.length; i++) stillMean[i] += f.cells[i] / CAL.still.length;
  return stillMean;
}

// Speaker -> mic round trip. Run every session: it can change when the phone restarts audio.
async function measureLatency(n) {
  calUi(`Stay still: ${n} beeps`, 'Timing the speaker against the microphone.');
  const Ls = [], leaks = [];
  for (let i = 0; i < n; i++) {
    dots(n, i);
    const at = playCue('go');
    await waitMic(at + 0.6);
    let L = null;
    for (let j = 0; j < A.t.length; j++) if (A.t[j] > at && A.t[j] < at + 0.6 && A.full[j] > CAL.noiseFull * 15) { L = A.t[j] - at; break; }
    if (L != null) { Ls.push(L); leaks.push(peakIn(A.t, A.hp, at + L, at + L + 0.2)); }
    await tick(350);
  }
  dots(n, n);
  if (Ls.length < Math.min(3, n)) throw new Error('The microphone did not hear the beeps. Turn the media volume up and try again.');
  CAL.L = median(Ls);
  CAL.leak = Math.max(...leaks);
}

// Hit loudness and arm/foot zones: only when calibrating.
async function measureHitsZones(stillMean, lunge) {
  for (let attempt = 1; ; attempt++) {
    const hitPeaks = [], landPeaks = [];
    const armScore = new Float32Array(CAM.gw * CAM.gh), footScore = new Float32Array(CAM.gw * CAM.gh);
    let nArm = 0, nFoot = 0;
    const accum = (acc, t0, t1) => {
      const fr = CAM.frames.filter(f => f.t >= t0 && f.t <= t1);
      for (const f of fr) for (let i = 0; i < acc.length; i++) acc[i] += Math.max(0, f.cells[i] - stillMean[i]) / Math.max(1, fr.length);
    };
    calUi('At each beep: extend and hit the target', 'Straight extension, no prep. 5 times.');
    speak('At each beep, extend and hit.');
    await tick(2500);
    for (let i = 0; i < 5; i++) {
      dots(5, i);
      await tick(uniform(1200, 2200));
      const at = playCue('go');
      const w0 = at + CAL.L + 0.12, w1 = at + CAL.L + 2.0;
      await waitMic(w1);
      const pk = peakIn(A.t, A.hp, w0, w1);
      const m = hitMargin(CFG.hitSens);
      const h = crossings(A.t, A.hp, Math.max(pk * 0.3, CAL.noiseHp * 4 * m), w0, w1);
      if (pk > CAL.noiseHp * 6 * m && h.length) {
        hitPeaks.push(peakIn(A.t, A.hp, h[0], h[0] + 0.03));
        accum(armScore, at, h[0] - CAL.L); nArm++;
        $('calStatus').textContent = `Hit ${hitPeaks.length} heard`;
      } else $('calStatus').textContent = 'No hit heard';
      await tick(800);
    }
    dots(5, 5);
    if (lunge) {
      calUi('At each beep: advance-lunge SHORT of the target', '3 times. Land as you normally do: the landing must not count as a hit.');
      speak('At each beep, lunge short of the target.');
      await tick(3000);
      for (let i = 0; i < 3; i++) {
        dots(3, i);
        await tick(uniform(1500, 2500));
        const at = playCue('go');
        await waitMic(at + CAL.L + 2.2);
        landPeaks.push(peakIn(A.t, A.hp, at + CAL.L + 0.15, at + CAL.L + 2.2));
        accum(footScore, at, at + 1.6); nFoot++;
        await tick(2500);
      }
      dots(3, 3);
    }
    const th = hitThreshold(hitPeaks, landPeaks, CAL.noiseHp, S.pos === 'side' ? CAL.leak : 0, hitMargin(CFG.hitSens));
    const arm = nArm ? pickZone(armScore, CAM.gw, CAM.gh) : null;
    const foot = lunge && nFoot ? pickZone(footScore, CAM.gw, CAM.gh, { r0: Math.floor(CAM.gh * 0.6), exclude: arm }) : null;
    let why = !th.ok ? th.why : !arm ? 'arm not seen' : lunge && !foot ? 'front foot not seen' : null;
    CAL.warn = '';
    if (why && attempt >= 3 && !th.ok && hitPeaks.length >= 3 && arm && (!lunge || foot)) {
      CAL.thr = Math.min(...hitPeaks) * 0.5;
      CAL.warn = th.quiet ? `Hits only ${th.ratio}x room noise: noise may count as hits. Quieter room, or raise Hit sensitivity.`
        : 'Landings may count as hits: use a harder target or a softer floor.';
      why = null;
    } else if (th.ok) CAL.thr = th.thr;
    if (why) {
      const detail = th.quiet && th.ratio != null ? ` Hits ${th.ratio}x room noise at sensitivity ${CFG.hitSens}. Raise Hit sensitivity in Settings, hit harder, or quiet the room.` : '';
      if (attempt >= 3) throw new Error(`Set-up failed: ${why}.${detail}`);
      $('calStatus').textContent = `Again: ${why}.${detail}`;
      await speak(`Again. ${why}.`);
      continue;
    }
    CAL.arm = arm; CAL.foot = foot; CAL.lunge = lunge;
    return;
  }
}

function zoneThresholds() {
  CAL.armThr = zoneThr(CAL.arm, CAL.still);
  CAL.footThr = CAL.foot ? zoneThr(CAL.foot, CAL.still) : null;
  CAL.allThr = zoneThr(ALL(), CAL.still);
}

const KEEP = ['ts', 'thr', 'arm', 'foot', 'lunge', 'gw', 'gh', 'warn', 'noiseHp', 'hitHz'];
function savedCal() {
  const c = db.cal && db.cal[S.pos];
  if (!c) return null;
  if (TESTS[S.test].lunge && !c.lunge) return null;
  if ((c.hitHz || 2500) !== CFG.hitHz) return null;   // set up for another hit band
  return c;
}

// Full set-up when asked (or nothing saved); otherwise reuse hits and zones and only re-measure noise and timing.
async function prepare() {
  show('calib');
  setHitBand();
  const T = TESTS[S.test];
  const saved = savedCal();
  const full = S.forceCal || !saved || saved.gw !== CAM.gw || saved.gh !== CAM.gh;
  $('calMode').textContent = S.pos.toUpperCase() + (full ? ' · CALIBRATE' : ' · SAVED SET-UP');
  CAL = full ? { hitHz: CFG.hitHz } : { hitHz: CFG.hitHz, thr: saved.thr, arm: saved.arm, foot: saved.foot, lunge: saved.lunge, warn: saved.warn };
  $('ovl').getContext('2d').clearRect(0, 0, 9999, 9999);
  dots(0, 0);
  if (!full) drawZones();
  await takeGuard();
  const stillMean = await measureStill();
  await measureLatency(full ? 5 : 3);
  if (!full) {
    zoneThresholds();
    drawZones();
    const louder = CAL.noiseHp * 6 * hitMargin(CFG.hitSens) > CAL.thr;
    calUi('Ready', `Saved set-up from ${new Date(saved.ts).toLocaleDateString()}. Phone must be where it was. If the boxes are off your arm, Cancel and tick Recalibrate.`,
      louder ? 'Room is louder than at set-up: recalibrate if noise counts as hits.' : `Round trip ${Math.round(CAL.L * 1000)} ms`);
    await sleep(1500);
    return;
  }
  for (;;) {
    await measureHitsZones(stillMean, T.lunge);
    zoneThresholds();
    drawZones();
    calUi('Set', 'Three quick hits within 5 s to redo the hits and zones.', CAL.warn || `Round trip ${Math.round(CAL.L * 1000)} ms`);
    await speak('Set. Three quick hits to redo.');
    const r0 = micNow();
    await tick(5000);
    if (crossings(A.t, A.hp, CAL.thr, r0, micNow()).length >= 3) { await speak('Redo.'); continue; }
    break;
  }
  db.cal = db.cal || {};
  db.cal[S.pos] = Object.fromEntries(KEEP.map(k => [k, k === 'ts' ? new Date().toISOString() : k === 'gw' ? CAM.gw : k === 'gh' ? CAM.gh : CAL[k]]));
  S.forceCal = false;
  save();
}

// ---------- one rep ----------
const runCls = c => { $('run').className = 'screen on' + (c ? ' cue-' + c : ''); };
function idle(text = '', sub = '') { runCls(''); $('cueText').className = 'small'; $('cueText').textContent = text; $('cueSub').textContent = sub; }

async function present(kind) {
  if (S.pos === 'side') {
    const at = playCue(kind);
    $('cueText').className = 'small'; $('cueText').textContent = kind === 'prep' ? 'Prep' : '·';
    return at;
  }
  return new Promise(res => requestAnimationFrame(() => {
    runCls(kind);
    $('cueText').className = '';
    $('cueText').textContent = kind === 'go' ? 'GO' : kind === 'nogo' ? 'NO' : kind === 'abort' ? 'ABORT' : 'PREP';
    $('fb').textContent = '';
    requestAnimationFrame(ts => res(perfToCtx(ts)));
  }));
}

async function doRep(ph) {
  try { return await repInner(ph); } catch (e) { if (e === SKIP) { idle('', ''); return null; } throw e; }
}

async function repInner({ phase, block, deadline }) {
  const T = TESTS[S.test];
  const cue = phase === 'block' && deck ? deck.next() : 'go';
  const rec = {
    ts: new Date().toISOString(), pos: S.pos, test: S.test, prepAction: T.prep ? S.prepAction : '',
    phase, block, cue, result: null, why: '', rt: null, armMs: null, footMs: null, deadline,
  };
  idle('', T.prep ? S.prepAction : '');

  // foreperiod: any hit here is early
  const m0 = micNow(), tEnd = performance.now() + foreperiod() * 1000;
  while (performance.now() < tEnd) {
    await tick();
    const h = crossings(A.t, A.hp, CAL.thr, m0, micNow());
    if (h.length) {
      if (await tripleHit(h[0])) { pause(); await tick(); }
      if (phase === 'block' && deck) deck.putBack(cue);
      return finishRep(rec, 'early', 'hit before cue');
    }
  }

  const ignore = [];
  let prepT = null;
  if (T.prep) {
    prepT = await present('prep');
    ignore.push([prepT + CAL.L, prepT + CAL.L + 0.2]);
    const cueAt = prepT + uniform(CFG.prepGapMin, CFG.prepGapMax);
    while (S.pos === 'side' ? ac.currentTime < cueAt - 0.05 : nowPres() < cueAt - 0.01) await tick(5);
  }
  const cueT = await present(cue);
  if (S.pos === 'side') ignore.push([cueT + CAL.L, cueT + CAL.L + 0.2]);
  // Abort: some block Go cues are followed by a red ABORT after an adaptive delay.
  let abortT = null;
  if (cue === 'go' && phase === 'block' && S.aborts && Math.random() < CFG.abortPct) {
    const key = db.keys[keyOf()] = db.keys[keyOf()] || {};
    rec.cue = 'abort';
    rec.abortMs = key.abortMs || CFG.abortStart;
    const at = cueT + rec.abortMs / 1000;
    if (S.pos === 'side') {
      playAt('abort', at); abortT = at;
      ignore.push([at + CAL.L, at + CAL.L + 0.25]);
    } else {
      while (nowPres() < at - 0.012) await tick(2);
      abortT = await present('abort');
    }
  }
  const winEnd = cueT + (cue === 'go' && !abortT ? ((deadline || 1500) + 500) / 1000 : 1.2);
  await waitMic(winEnd + CAL.L + 0.05);

  if (T.prep) {
    const pre = crossings(A.t, A.hp, CAL.thr, prepT + CAL.L, cueT + CAL.L, 0.12, ignore);
    if (pre.length) { if (phase === 'block' && deck) deck.putBack(cue); return finishRep(rec, 'early', 'hit during prep'); }
    if (zoneOnset(ALL(), CAL.allThr, prepT, prepT + CFG.prepSeenSec) == null) return finishRep(rec, 'void', 'no prep seen');
  }
  const hits = crossings(A.t, A.hp, CAL.thr, cueT + CAL.L, winEnd + CAL.L, 0.12, ignore);
  // Hit log: every sharp sound over a quarter of the threshold, from the start of the wait to the end of
  // the window. ms from the cue (negative = before it) : loudness as a multiple of the threshold.
  {
    const lo = CAL.thr * 0.25, w0 = m0, w1 = winEnd + CAL.L;
    rec.sens = CFG.hitSens; rec.hitHz = CFG.hitHz;
    rec.noiseX = +(CAL.noiseHp / CAL.thr).toFixed(2);
    rec.peakX = +(peakIn(A.t, A.hp, cueT + CAL.L + 0.2, w1) / CAL.thr).toFixed(2);
    rec.sounds = crossings(A.t, A.hp, lo, w0, w1, 0.12, ignore)
      .map(e => `${Math.round((e - CAL.L - cueT) * 1000)}:${(peakIn(A.t, A.hp, e, e + 0.03) / CAL.thr).toFixed(2)}`).join(' ');
  }
  const hitT = hits.length ? hits[0] - CAL.L : null;

  if (!T.prep) {
    // Recorded only, not scored yet: arm movement in the second before the cue, and starts under 150 ms.
    const pre = zoneOnset(CAL.arm, CAL.armThr, cueT - 1.0, cueT);
    if (pre != null) rec.armPreMs = Math.round((pre - cueT) * 1000);
    const sA = series(CAL.arm, cueT - 0.12, cueT);
    if (!anyOver(sA.t, sA.v, CAL.armThr, cueT - 0.1, cueT)) {
      const a = zoneOnset(CAL.arm, CAL.armThr, cueT, winEnd);
      if (a != null) rec.armMs = Math.round((a - cueT) * 1000);
    }
    if (CAL.foot) {
      const sF = series(CAL.foot, cueT - 0.12, cueT);
      if (!anyOver(sF.t, sF.v, CAL.footThr, cueT - 0.1, cueT)) {
        const f = zoneOnset(CAL.foot, CAL.footThr, cueT, winEnd);
        if (f != null) rec.footMs = Math.round((f - cueT) * 1000);
      }
    }
  }

  rec.anticip = rec.armPreMs != null || (rec.armMs != null && rec.armMs < 150) ? 1 : 0;
  if (abortT) {
    const key = db.keys[keyOf()];
    if (hitT != null) rec.rt = Math.round((hitT - cueT) * 1000);
    let res, why = '';
    if (hitT != null && hitT < abortT + 0.05) { res = 'beat'; why = 'hit before the abort'; }
    else if (hitT != null) { res = 'false'; why = 'hit through abort'; }
    else res = 'stopped';
    // Harder when you stop (later abort), easier when you hit through or beat it.
    const cap = Math.max(CFG.abortMin, (db.keys[keyOf()].baseline || 700) - 100);
    key.abortMs = Math.min(cap, Math.max(CFG.abortMin, rec.abortMs + (res === 'stopped' ? CFG.abortStep : -CFG.abortStep)));
    save();
    return finishRep(rec, res, why);
  }
  // Arm seen moving but no hit heard: almost always a hit the microphone missed. Void, no deadline change.
  if (cue === 'go' && hitT == null && rec.armMs != null) return finishRep(rec, 'void', 'hit not heard');
  if (cue === 'go') {
    const r = scoreGo({ cueT, hitT, deadline });
    rec.rt = r.rt;
    return finishRep(rec, r.result, r.why || (hitT == null ? 'no hit' : ''));
  }
  if (hitT != null) { rec.rt = Math.round((hitT - cueT) * 1000); return finishRep(rec, 'false', 'hit on No-Go'); }
  if (S.nogo === 'hold' && !T.prep && rec.armMs != null && rec.armMs < 1000) return finishRep(rec, 'false', 'arm moved');
  return finishRep(rec, 'correct', '');
}

async function finishRep(rec, result, why) {
  rec.result = result; rec.why = why;
  const T = TESTS[S.test];
  let say, show;
  const over = rec.rt != null && rec.deadline ? rec.rt - rec.deadline : null;
  switch (result) {
    case 'ok': say = `${rec.rt}`; show = `${rec.rt} ms`; break;
    case 'ontime': say = 'On time'; show = `On time · ${rec.rt} ms`; break;
    case 'late': say = rec.rt == null ? 'Missed' : `Late, ${over}`; show = rec.rt == null ? 'No hit' : `Late +${over} ms`; break;
    case 'miss': say = 'No hit'; show = 'No hit'; break;
    case 'false': say = why === 'guessed' ? 'Guessed' : why === 'arm moved' ? 'Arm moved' : why === 'hit through abort' ? 'Hit through abort' : 'False start'; show = say; break;
    case 'stopped': say = 'Stopped'; show = `Abort: stopped · ${rec.abortMs} ms`; break;
    case 'beat': say = 'Too quick for the abort'; show = `Hit before the abort (${rec.abortMs} ms)`; break;
    case 'early': say = 'Early'; show = 'Early: hit before the cue'; break;
    case 'void': say = why === 'hit not heard' ? 'Hit not heard' : 'No prep'; show = why === 'hit not heard' ? 'Hit not heard: rep void' : 'No prep seen: rep void'; break;
    default: say = 'Good'; show = 'Held: good';
  }
  if (T.lunge && rec.cue === 'go' && rec.armMs != null && rec.footMs != null) {
    const lead = rec.footMs - rec.armMs;
    say += lead > 0 ? '. Arm first' : '. Foot first';
    $('armLine').textContent = `Arm ${rec.armMs} ms · foot ${rec.footMs} ms · ${lead > 0 ? 'arm leads by ' + lead : 'foot leads by ' + -lead} ms`;
  } else if (rec.armMs != null && rec.cue === 'go') {
    $('armLine').textContent = `Arm starts ${rec.armMs} ms` + (rec.rt ? ` · moving ${rec.rt - rec.armMs} ms` : '');
  } else $('armLine').textContent = '';
  idle('', '');
  $('fb').textContent = show;
  if (S.pos === 'side') await speak(say); else await sleep(700);
  return rec;
}

// ---------- session ----------
let wake = null;
async function session() {
  run = { abort: false, paused: false, active: true };
  const reps = [];
  const startTs = new Date().toISOString();
  let baseline = null, d0 = null, deadline = null, blocksDone = 0, today = null;
  try { wake = await navigator.wakeLock.request('screen'); } catch { wake = null; }
  try {
    show('calib');
    calUi('Starting camera and microphone…');
    await startAudio();
    await startCamera(S.pos === 'front' ? 'user' : S.sideCam);
    await prepare();

    show('run');
    const T = TESTS[S.test];
    const head = t => { $('runHead').textContent = `${S.pos === 'front' ? 'Front' : 'Side'} · ${T.label} · ${t}`; };
    counters([]);
    const k = keyOf();
    const kept = db.keys[k] && db.keys[k].baseline;
    if (kept && !S.forceBase) {
      baseline = kept;
      await speak(`Saved baseline ${baseline}.`);
    } else {
      $('dlRun').textContent = 'baseline';
      await speak(`Baseline. ${CFG.baselineReps} reps, all go.`);
      const bl = [];
      let tries = 0;
      while (bl.length < CFG.baselineReps) {
        head(`Baseline ${bl.length + 1} of ${CFG.baselineReps}`); $('runTime').textContent = '';
        if (++tries > CFG.baselineReps * 2 + 5) throw new Error('Baseline failed: too many reps without a clean hit.');
        const r = await doRep({ phase: 'baseline', block: 0, deadline: null });
        if (!r) continue;
        reps.push(r);
        if (r.result === 'ok') bl.push(r.rt);
      }
      baseline = Math.round(median(bl));
      db.keys[k] = db.keys[k] || {};
      db.keys[k].baseline = baseline;
      const mv = reps.filter(r => r.phase === 'baseline' && r.result === 'ok' && r.armMs != null).map(r => r.rt - r.armMs);
      db.keys[k].baseMove = mv.length >= 3 ? Math.round(median(mv)) : null;
      db.keys[k].baselineTs = new Date().toISOString();
      S.forceBase = false;
      save();
    }
    // Extension block: all Go, same random waits. A baseline measured this session already is one.
    const blReps = reps.filter(r => r.phase === 'baseline');
    if (blReps.length) today = todayRef(blReps);
    else {
      await splash('Extension block', ['Every cue is Go.', `${CFG.warmReps} extensions. The first ${CFG.warmSkip} are warm-up.`], 5, 'Extension block. Every cue is go.');
      const ext = [];
      let tries = 0;
      while (ext.length < CFG.warmReps && ++tries <= CFG.warmReps * 2) {
        head(`Extensions ${ext.length + 1} of ${CFG.warmReps}`); $('runTime').textContent = ''; $('dlRun').textContent = 'none';
        const r = await doRep({ phase: 'ext', block: 0, deadline: null });
        if (!r) continue;
        reps.push(r); ext.push(r);
      }
      today = todayRef(ext);
    }
    const saved = db.keys[k] && db.keys[k].deadline;
    deadline = d0 = initialDeadline(baseline, saved);
    await splash('Go / No-Go', [today && today.rt != null ? `Extensions today: ${today.rt} ms` : 'Extensions today: not enough clean hits', `Deadline ${deadline} ms`, `${CFG.blocks} blocks of ${Math.round(CFG.blockSec / 60 * 10) / 10} min`], 5,
      `Go, No-Go. ${today && today.rt != null ? 'Extensions ' + today.rt + '.' : ''} Deadline ${deadline}.`);

    for (let b = 1; b <= CFG.blocks; b++) {
      head(`Block ${b} of ${CFG.blocks}`);
      deck = cueDeck(CFG.goRatio);
      await speak(`Block ${b}`);
      const t0 = performance.now();
      while (performance.now() - t0 < CFG.blockSec * 1000) {
        const left = Math.max(0, CFG.blockSec - (performance.now() - t0) / 1000);
        $('runTime').textContent = `${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')} left`;
        $('dlRun').textContent = `${deadline} ms` + (run.gated ? ' · held: No-Go under 70%' : '');
        const r = await doRep({ phase: 'block', block: b, deadline });
        if (!r) continue;
        reps.push(r);
        if (r.cue === 'go' && (r.result === 'ontime' || r.result === 'late')) {
          const gate = nogoGateOk(reps);
          if (r.result === 'late' || gate) deadline = nextDeadline(deadline, r.result === 'ontime', baseline);
          run.gated = !gate;
        }
        $('dlRun').textContent = `${deadline} ms` + (run.gated ? ' · held: No-Go under 70%' : '');
        counters(reps);
      }
      blocksDone = b;
      if (b < CFG.blocks) await rest(b, reps.filter(r => r.phase === 'block' && r.block === b), today);
    }
  } catch (e) {
    if (e !== ABORT) {
      run.active = false;
      try { wake && wake.release(); } catch {}
      speechSynthesis.cancel();
      show('calib');
      calUi('Stopped', '', '');
      $('calStatus').innerHTML = `<span class="err">${e.message || e}</span>`;
      $('calCancel').textContent = 'Back';
      return;
    }
  }
  run.active = false;
  $('overlay').classList.remove('on');
  try { wake && wake.release(); } catch {}
  finish(reps, baseline, d0, deadline, blocksDone, startTs, today);
}

// Full-screen card: title, lines, countdown. Taps fall through to the run screen (pause still works).
async function splash(title, lines, secs, say) {
  $('spTitle').textContent = title;
  $('spLines').innerHTML = lines.map(l => `<div>${l}</div>`).join('');
  $('spCount').textContent = `Starts in ${secs}`;
  $('splash').classList.add('on');
  try {
    if (say) await speak(say);
    const t0 = performance.now();
    for (;;) {
      const left = secs - (performance.now() - t0) / 1000;
      if (left <= 0) break;
      $('spCount').textContent = `Starts in ${Math.ceil(left)}`;
      try { await tick(250); } catch (e) { if (e !== SKIP) throw e; }
    }
  } finally { $('splash').classList.remove('on'); }
}

async function rest(b, br, today) {
  idle('Rest', '');
  const go = br.filter(r => r.cue === 'go' && r.result !== 'void'), ng = br.filter(r => r.cue === 'nogo');
  const on = go.filter(r => r.result === 'ontime').length, held = ng.filter(r => r.result === 'correct').length;
  const med = median(go.filter(r => r.rt != null && r.result !== 'false').map(r => r.rt));
  const cost = Number.isFinite(med) && today && today.rt != null ? Math.round(med) - today.rt : null;
  $('spTitle').textContent = `Block ${b} of ${CFG.blocks}`;
  $('spLines').innerHTML = `<div class="spBig"><span>Go on time</span><b>${pct(on, go.length)}</b></div>` +
    `<div class="spBig"><span>No-Go held</span><b>${pct(held, ng.length)}</b></div>` +
    (() => { const c = outcomeCounts(br); return `<div>Go: ${c.go_ontime} on time · ${c.go_late} late · ${c.go_miss} missed</div><div>No-Go: ${c.ng_held} held · ${c.ng_twitch} twitch · ${c.ng_hit} hit</div>`; })() +
    (cost != null ? `<div>Decision cost ${sgn(cost)} ms</div>` : '') +
    (br.some(r => r.cue === 'abort') ? `<div>Aborts stopped ${br.filter(r => r.cue === 'abort' && r.result === 'stopped').length} / ${br.filter(r => r.cue === 'abort' && r.result !== 'beat').length}</div>` : '');
  $('spCount').textContent = `Rest ${CFG.restSec}`;
  $('splash').classList.add('on');
  try {
    await speak(`Block ${b}. Go on time ${pct(on, go.length)}. No-Go held ${pct(held, ng.length)}. Rest.`);
    const t0 = performance.now();
    for (;;) {
      const left = CFG.restSec - (performance.now() - t0) / 1000;
      if (left <= 0) break;
      $('spCount').textContent = `Rest ${Math.ceil(left)}`;
      if (Math.ceil(left) === 10 && !rest.said) { rest.said = true; speak('Take guard'); }
      try { await tick(250); } catch (e) { if (e !== SKIP) throw e; }
    }
  } finally { $('splash').classList.remove('on'); }
  rest.said = false;
}

function counters(reps) {
  const bl = reps.filter(r => r.phase === 'block');
  $('cOn').textContent = bl.filter(r => r.result === 'ontime').length;
  $('cLate').textContent = bl.filter(r => r.result === 'late').length;
  $('cFalse').textContent = bl.filter(r => r.result === 'false' || r.result === 'early').length;
}

function finish(reps, baseline, d0, d1, blocksDone, startTs, today) {
  const blockReps = reps.filter(r => r.phase === 'block');
  db.reps.push(...reps);
  if (db.reps.length > 50000) db.reps.splice(0, db.reps.length - 50000);
  if (!baseline || blockReps.length < 10) {
    save(); stopMedia(); renderSetup(); show('setup'); return;
  }
  const k = keyOf();
  db.keys[k] = db.keys[k] || {};
  const T = TESTS[S.test];
  const prior = db.sessions.filter(p => p.v === 2 && p.pos === S.pos && p.test === S.test && p.goRatio === CFG.goRatio && !p.flagged);
  const s = judge(summarize(reps, baseline), { baseMove: db.keys[k].baseMove ?? baseMove(k), prior, today });
  s.todayRt = today ? today.rt : null; s.todayMove = today ? today.move : null;
  const rec = Object.assign({ startTs, ts: new Date().toISOString(), pos: S.pos, test: S.test, prepAction: T.prep ? S.prepAction : '', goRatio: CFG.goRatio, baseline, deadlineStart: d0, deadlineEnd: d1, blocks: blocksDone }, s);
  db.sessions.push(rec);
  if (!s.flagged) db.keys[k].deadline = d1;
  save();
  stopMedia();

  $('sumHead').textContent = `${S.pos === 'front' ? 'Front' : 'Side'} · ${T.label}${T.prep ? ' · ' + S.prepAction : ''} · ${blocksDone} of ${CFG.blocks} blocks`;
  const rows = [
    ...ocRows(s.oc),
    ['Median Go time', s.medianGo != null ? `${s.medianGo} ms` : '–'],
    ['Baseline', `${baseline} ms`],
    ['Extensions today', s.todayRt != null ? `${s.todayRt} ms (${sgn(s.todayRt - baseline)} vs baseline)` : '–'],
    ['Decision cost', s.decision != null ? `${sgn(s.decision)} ms over ${s.todayRt != null ? "today's extensions" : 'baseline'}` : '–'],
    ['Vs last 3 sessions', s.trend != null ? `${sgn(s.trend)} ms${s.trend > CFG.slowLimit ? ' (flagged)' : ''}` : `after ${CFG.refSessions} sessions`],
    ['Arm movement', s.medianMove != null ? `${s.medianMove} ms` + (s.moveSlow != null ? ` (${sgn(s.moveSlow)} vs ${s.todayMove != null ? 'extensions' : 'baseline'}${s.moveSlow > CFG.moveLimit ? ', flagged' : ''})` : '') : '–'],
    ['Deadline', `${d0} → ${d1} ms`],
  ];
  if (s.medianStart) rows.push(['Median arm start', `${s.medianStart} ms`]);
  if (T.lunge) rows.push(['Arm first', `${s.armFirst} / ${s.armFirstN}`]);
  if (T.prep) rows.push(['Void (no prep seen)', s.voids]);
  if (s.abortN || s.abortBeat) rows.push(['Abort delay reached', `${db.keys[k].abortMs} ms`]);
  $('sumList').innerHTML = rows.map(([a, b]) => `<div class="kv"><span>${a}</span><b>${b}</b></div>`).join('');
  $('sumNote').textContent = (s.flagged
    ? `Flagged: ${s.flagReason}. This session's deadline is discarded; next session starts from ${db.keys[k].deadline ? db.keys[k].deadline + ' ms' : 'the baseline'}.`
    : `Deadline saved: next session for this test starts at ${d1} ms.`) +
    ' Decision cost is the time it takes to choose Go or No-Go; bring it down while No-Go stays held.';
  show('summary');
  if (S.pos === 'side') speak(`Done. Go on time ${pct(s.onTime, s.goN)}. No-Go held ${pct(s.nogoOk, s.nogoN)}. Decision cost ${s.decision} milliseconds.${s.flagged ? ' Flagged, ' + s.flagReason + '.' : ''}`);
}

// Outcome breakdown as summary rows: count and share of its cue.
function ocRows(c) {
  const line = (k, n) => [k, `${c[n]} (${pct(c[n], n.startsWith('go') ? c.goN : n.startsWith('ng') ? c.ngN : c.abN)})`];
  const rows = [
    [`<b>Go cues: ${c.goN}</b>`, ''],
    line('· On time', 'go_ontime'), line('· Late', 'go_late'), line('· Missed (no move)', 'go_miss'),
  ];
  if (c.go_guess) rows.push(line('· Guessed (<100 ms)', 'go_guess'));
  rows.push([`<b>No-Go cues: ${c.ngN}</b>`, ''], line('· Held', 'ng_held'), line('· Twitch (arm moved)', 'ng_twitch'), line('· Hit', 'ng_hit'));
  if (c.abN || c.ab_beat) rows.push([`<b>Abort cues: ${c.abN}</b>`, ''], line('· Stopped', 'ab_stopped'), line('· Hit through', 'ab_through'), ['· Too quick for abort', c.ab_beat]);
  rows.push(['Early (before cue)', c.early], ['Not heard (void)', c.go_unheard]);
  return rows;
}
const OC_COL = { go_ontime: '#00b894', go_late: '#f47230', go_miss: '#9887ef', ng_held: '#00b894', ng_twitch: '#f2a600', ng_hit: '#ec4647' };
function ocBar(c, keys, total) {
  if (!total) return '<span class="mu">–</span>';
  return `<div class="ocbar">${keys.map(k => c[k] ? `<i style="width:${100 * c[k] / total}%;background:${OC_COL[k]}"></i>` : '').join('')}</div>` +
    `<span class="ocpct">${pct(c[keys[0]], total)}</span>`;
}
function repsOf(s) {
  const k = `${s.pos}|${s.test}`, t1 = Date.parse(s.ts), t0 = s.startTs ? Date.parse(s.startTs) : t1 - 40 * 60e3;
  return db.reps.filter(r => `${r.pos}|${r.test}` === k && r.phase === 'block' && Date.parse(r.ts) >= t0 && Date.parse(r.ts) <= t1);
}

// ---------- history ----------
function renderHistory() {
  const pos = S.histPos;
  const rows = db.sessions.filter(s => s.pos === pos).slice().reverse();
  $('histKey').textContent = `${rows.length} sessions`;
  const short = { arm: 'Arm', dis: 'Diseng', prep_arm: 'Prep+arm', lunge: 'Lunge', prep_lunge: 'Prep+lunge' };
  $('histTable').innerHTML = '<tr><th>Date</th><th>Test</th><th>Go: on time</th><th>No-Go: held</th><th>Cost</th><th></th></tr>' +
    rows.map(s => {
      const fl = s.v === 2 && s.flagged;
      const c = s.oc || outcomeCounts(repsOf(s));
      const when = new Date(s.ts).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      return `<tr><td>${when}</td><td>${short[s.test] || s.test}</td><td>${ocBar(c, ['go_ontime', 'go_late', 'go_miss'], c.goN)}</td><td>${ocBar(c, ['ng_held', 'ng_twitch', 'ng_hit'], c.ngN)}</td><td class="${fl ? 'flag' : ''}">${sgn(s.decision ?? s.slowing)}${fl ? ' !' : ''}</td><td><button class="del" data-ts="${s.ts}" aria-label="Delete session">✕</button></td></tr>`;
    }).join('');
  document.querySelectorAll('#histTable .del').forEach(b => b.onclick = () => deleteSession(b.dataset.ts));
  document.querySelectorAll('.seg[data-key=histPos] button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === pos)));
}

// Baseline arm movement time for a saved baseline that predates baseMove: from its stored reps.
function baseMove(k) {
  const key = db.keys[k];
  if (!key || !key.baselineTs) return null;
  const t1 = Date.parse(key.baselineTs), t0 = t1 - 15 * 60e3;
  const mv = db.reps.filter(r => r.phase === 'baseline' && `${r.pos}|${r.test}` === k && r.result === 'ok' && r.armMs != null && r.rt != null)
    .filter(r => { const t = Date.parse(r.ts); return t >= t0 && t <= t1; }).map(r => r.rt - r.armMs);
  return mv.length >= 3 ? Math.round(median(mv)) : null;
}

function deleteSession(ts) {
  const i = db.sessions.findIndex(s => s.ts === ts);
  if (i < 0) return;
  const s = db.sessions[i];
  const when = new Date(s.ts).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  if (!confirm(`Delete the ${TESTS[s.test] ? TESTS[s.test].label : s.test} session of ${when}? Its reps go too.`)) return;
  const k = `${s.pos}|${s.test}`;
  const latest = db.sessions.filter(x => `${x.pos}|${x.test}` === k).pop() === s;
  const t1 = Date.parse(s.ts), t0 = s.startTs ? Date.parse(s.startTs) : t1 - 40 * 60e3;
  db.reps = db.reps.filter(r => !(`${r.pos}|${r.test}` === k && (r.phase === 'block' || r.phase === 'ext') && Date.parse(r.ts) >= t0 && Date.parse(r.ts) <= t1));
  db.sessions.splice(i, 1);
  // Undo its deadline gain if it was the last session on this test and its deadline was kept.
  if (latest && !s.flagged && db.keys[k] && db.keys[k].deadline === s.deadlineEnd) db.keys[k].deadline = s.deadlineStart;
  save(); renderHistory();
}

async function exportCsv() {
  const name = `gonogo-reps-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.csv`;
  const text = toCsv(db.reps);
  try {
    const f = new File([text], name, { type: 'text/csv' });
    if (navigator.canShare && navigator.canShare({ files: [f] })) { await navigator.share({ files: [f], title: name }); return; }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  const blob = new Blob([text], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ---------- settings ----------
function renderCfg() {
  $('cfgList').innerHTML = EDIT.map(([k, lab, lo, hi, st, fmt, sub]) =>
    `<div class="kv" style="align-items:center"><span><span style="display:block">${lab}</span><span class="mu" style="font-size:12px">${sub}</span></span>` +
    `<span class="step"><button data-k="${k}" data-d="-1" ${cfgVal(k) <= lo + 1e-9 ? 'disabled' : ''}>−</button><b>${fmt(cfgVal(k))}</b><button data-k="${k}" data-d="1" ${cfgVal(k) >= hi - 1e-9 ? 'disabled' : ''}>+</button></span></div>`).join('');
}
function stepCfg(k, d) {
  const [, , lo, hi, st] = EDIT.find(e => e[0] === k);
  let v = Math.round((cfgVal(k) + d * st) * 100) / 100;
  v = Math.min(hi, Math.max(lo, v));
  if (k === 'abortMs') { const kk = `${S.pos}|${S.test}`; db.keys[kk] = db.keys[kk] || {}; db.keys[kk].abortMs = v; save(); renderCfg(); return; }
  if (k === 'fpMax' && v < CFG.fpMin + 1) return;
  if (k === 'fpMin' && v > CFG.fpMax - 1) return;
  CFG[k] = v; S.cfg[k] = v; save(); renderCfg();
}

// ---------- wiring ----------
buildSetup();
renderSetup();
$('startBtn').onclick = () => { $('calCancel').textContent = 'Cancel'; session(); };
$('calCancel').onclick = () => { run.abort = true; run.active = false; speechSynthesis.cancel(); stopMedia(); renderSetup(); show('setup'); };
$('run').addEventListener('click', () => pause());
$('ovResume').onclick = () => { run.paused = false; $('overlay').classList.remove('on'); };
$('ovEnd').onclick = () => { run.abort = true; run.paused = false; $('overlay').classList.remove('on'); };
$('histBtn').onclick = () => { S.histPos = S.pos; renderHistory(); show('history'); };
$('sumHist').onclick = () => { S.histPos = S.pos; renderHistory(); show('history'); };
$('sumDone').onclick = () => { renderSetup(); show('setup'); };
$('histBack').onclick = () => { renderSetup(); show('setup'); };
$('csvBtn').onclick = exportCsv;
$('cfgBtn').onclick = () => { renderCfg(); show('settings'); };
$('cfgList').addEventListener('click', e => { const b = e.target.closest('button[data-k]'); if (b) stepCfg(b.dataset.k, +b.dataset.d); });
$('cfgReset').onclick = () => { for (const [k] of EDIT) if (k !== 'abortMs') CFG[k] = DEFAULTS[k]; S.cfg = {}; save(); renderCfg(); };
$('cfgBack').onclick = () => {
  if (run.active && run.inCfg) {
    run.inCfg = false;
    show('run');
    if (run.splashOn) $('splash').classList.add('on');
    if (CFG.hitSens !== run.sensAtPause || CFG.hitHz !== run.hzAtPause) $('ovText').textContent = 'Hit detection changed: Recalibrate to apply it.';
    $('overlay').classList.add('on');
    return;
  }
  renderSetup(); show('setup');
};
$('ovCfg').onclick = () => {
  run.inCfg = true; run.sensAtPause = CFG.hitSens; run.hzAtPause = CFG.hitHz;
  run.splashOn = $('splash').classList.contains('on');
  $('overlay').classList.remove('on'); $('splash').classList.remove('on');
  renderCfg(); show('settings');
};
$('ovRecal').onclick = () => { run.recal = true; };
$('calTog').onclick = () => { S.forceCal = !S.forceCal; save(); renderSetup(); };
$('baseTog').onclick = () => { S.forceBase = !S.forceBase; save(); renderSetup(); };
$('abortTog').onclick = () => { S.aborts = !S.aborts; save(); renderSetup(); };
$('appVer').textContent = APP_VERSION;
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

// test hook (used by the headless check only)
window.__gng = { CAL: () => CAL, A, CAM, S, splash, rest, present, run: () => run };
