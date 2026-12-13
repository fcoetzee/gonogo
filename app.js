import {
  CFG, TESTS, PREPS, foreperiod, uniform, median, quantile, meanSd, initialDeadline, nextDeadline,
  hitThreshold, onset, anyOver, crossings, peakIn, pickZone, zoneMean, scoreGo, summarize, toCsv,
} from './core.js';

const $ = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- storage ----------
const LS = 'gng.v1';
let db;
try { db = JSON.parse(localStorage.getItem(LS)) || {}; } catch { db = {}; }
db.settings = Object.assign({ pos: 'front', test: 'arm', prepAction: PREPS[0], nogo: 'hold', sideCam: 'user', histPos: 'front' }, db.settings);
db.keys = db.keys || {};
db.reps = db.reps || [];
db.sessions = db.sessions || [];
const S = db.settings;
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
  $('dlNow').textContent = k && k.deadline ? `${k.deadline} ms (last saved)` : 'set by baseline';
  const last = db.sessions.filter(s => s.pos === S.pos && s.test === S.test).pop();
  $('lastLine').textContent = last
    ? `Last: ${new Date(last.ts).toLocaleDateString()} · Go ${pct(last.onTime, last.goN)} · No-Go ${pct(last.nogoOk, last.nogoN)} · slowing ${sgn(last.slowing)} ms`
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
  const node = new AudioWorkletNode(ac, 'mic-processor');
  node.port.onmessage = e => {
    const b = e.data;
    for (let i = 0; i < b.length; i += 3) { A.t.push(b[i]); A.hp.push(b[i + 1]); A.full.push(b[i + 2]); }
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
function playCue(kind) {
  const at = ac.currentTime + 0.04;
  if (kind === 'prep') { tone(660, 0.05, at); tone(660, 0.05, at + 0.09); }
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
function speak(text) {
  return new Promise(res => {
    if (!('speechSynthesis' in window)) return res();
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.1;
    let done = false;
    const fin = () => { if (!done) { done = true; setTimeout(res, 250); } };
    u.onend = fin; u.onerror = fin;
    speechSynthesis.speak(u);
    setTimeout(fin, 1200 + text.length * 80);
  });
}

// ---------- run control ----------
const ABORT = new Error('abort'), SKIP = new Error('skip');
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
    if (CAL.thr) {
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

async function calibrate() {
  show('calib');
  const T = TESTS[S.test];
  $('calMode').textContent = S.pos.toUpperCase();
  CAL = {};
  $('ovl').getContext('2d').clearRect(0, 0, 9999, 9999);
  dots(0, 0);

  for (let s = 10; s > 0; s--) {
    calUi('Take guard', S.pos === 'side' ? 'Phone 3 m to your side, square to your line. Back foot and target in frame.' : 'Phone beside the target, screen facing you.', `${s} s`);
    if (s === 10) speak('Take guard. Ten seconds.');
    if (s === 3) speak('Hold still');
    await tick(1000);
  }

  // still: noise floors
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

  // speaker -> mic round trip
  calUi('Stay still: 5 beeps', 'Timing the speaker against the microphone.');
  const Ls = [], leaks = [];
  for (let i = 0; i < 5; i++) {
    dots(5, i);
    const at = playCue('go');
    await waitMic(at + 0.6);
    let L = null;
    for (let j = 0; j < A.t.length; j++) if (A.t[j] > at && A.t[j] < at + 0.6 && A.full[j] > CAL.noiseFull * 15) { L = A.t[j] - at; break; }
    if (L != null) { Ls.push(L); leaks.push(peakIn(A.t, A.hp, at + L, at + L + 0.2)); }
    await tick(350);
  }
  dots(5, 5);
  if (Ls.length < 3) throw new Error('The microphone did not hear the beeps. Turn the media volume up and try again.');
  CAL.L = median(Ls);
  CAL.leak = Math.max(...leaks);

  // extensions (+ lunges): hit loudness and zones
  for (let attempt = 1; ; attempt++) {
    const hitPeaks = [], landPeaks = [];
    const armScore = new Float32Array(CAM.gw * CAM.gh), footScore = new Float32Array(CAM.gw * CAM.gh);
    let nArm = 0, nFoot = 0;
    const accum = (acc, t0, t1) => {
      const fr = CAM.frames.filter(f => f.t >= t0 && f.t <= t1);
      for (const f of fr) for (let i = 0; i < acc.length; i++) acc[i] += Math.max(0, f.cells[i] - stillMean[i]) / Math.max(1, fr.length);
    };
    calUi('At each beep: extend and hit the target', T.prep ? 'Straight extension, no prep. 5 times.' : '5 times.');
    speak('At each beep, extend and hit.');
    await tick(2500);
    for (let i = 0; i < 5; i++) {
      dots(5, i);
      await tick(uniform(1200, 2200));
      const at = playCue('go');
      const w0 = at + CAL.L + 0.12, w1 = at + CAL.L + 2.0;
      await waitMic(w1);
      const pk = peakIn(A.t, A.hp, w0, w1);
      const h = crossings(A.t, A.hp, Math.max(pk * 0.3, CAL.noiseHp * 4), w0, w1);
      if (pk > CAL.noiseHp * 6 && h.length) {
        hitPeaks.push(peakIn(A.t, A.hp, h[0], h[0] + 0.03));
        accum(armScore, at, h[0] - CAL.L); nArm++;
        $('calStatus').textContent = `Hit ${hitPeaks.length} heard`;
      } else $('calStatus').textContent = 'No hit heard';
      await tick(800);
    }
    dots(5, 5);
    if (T.lunge) {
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
    const th = hitThreshold(hitPeaks, landPeaks, CAL.noiseHp, CAL.leak);
    const arm = nArm ? pickZone(armScore, CAM.gw, CAM.gh) : null;
    const foot = T.lunge && nFoot ? pickZone(footScore, CAM.gw, CAM.gh, { r0: Math.floor(CAM.gh * 0.6), exclude: arm }) : null;
    let why = !th.ok ? th.why : !arm ? 'arm not seen' : T.lunge && !foot ? 'front foot not seen' : null;
    if (why && attempt >= 3 && th.ok === false && hitPeaks.length >= 3 && arm && (!T.lunge || foot)) {
      // give up separating landings: run anyway, warn
      CAL.thr = Math.min(...hitPeaks) * 0.5; CAL.warn = 'Landings may count as hits: use a harder target or a softer floor.';
      why = null;
    } else if (th.ok) CAL.thr = th.thr;
    if (why) {
      if (attempt >= 3) throw new Error(`Set-up failed: ${why}.`);
      await speak(`Again. ${why}.`);
      continue;
    }
    CAL.arm = arm; CAL.foot = foot;
    CAL.armThr = zoneThr(arm, CAL.still);
    CAL.footThr = foot ? zoneThr(foot, CAL.still) : null;
    CAL.allThr = zoneThr(ALL(), CAL.still);
    drawZones();
    calUi('Set', 'Three quick hits within 5 s to redo the hits and zones.', CAL.warn || `Round trip ${Math.round(CAL.L * 1000)} ms`);
    await speak('Set. Three quick hits to redo.');
    const r0 = micNow();
    await tick(5000);
    if (crossings(A.t, A.hp, CAL.thr, r0, micNow()).length >= 3) { await speak('Redo.'); attempt = 0; continue; }
    return;
  }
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
    $('cueText').textContent = kind === 'go' ? 'GO' : kind === 'nogo' ? 'NO' : 'PREP';
    $('fb').textContent = '';
    requestAnimationFrame(ts => res(perfToCtx(ts)));
  }));
}

async function doRep(ph) {
  try { return await repInner(ph); } catch (e) { if (e === SKIP) { idle('', ''); return null; } throw e; }
}

async function repInner({ phase, block, deadline }) {
  const T = TESTS[S.test];
  const cue = phase === 'baseline' || Math.random() < CFG.goRatio ? 'go' : 'nogo';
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
  const winEnd = cueT + (cue === 'go' ? ((deadline || 1500) + 500) / 1000 : 1.2);
  await waitMic(winEnd + CAL.L + 0.05);

  if (T.prep) {
    const pre = crossings(A.t, A.hp, CAL.thr, prepT + CAL.L, cueT + CAL.L, 0.12, ignore);
    if (pre.length) return finishRep(rec, 'early', 'hit during prep');
    if (zoneOnset(ALL(), CAL.allThr, prepT, prepT + CFG.prepSeenSec) == null) return finishRep(rec, 'void', 'no prep seen');
  }
  const hits = crossings(A.t, A.hp, CAL.thr, cueT + CAL.L, winEnd + CAL.L, 0.12, ignore);
  const hitT = hits.length ? hits[0] - CAL.L : null;

  if (!T.prep) {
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
    case 'false': say = why === 'guessed' ? 'Guessed' : why === 'arm moved' ? 'Arm moved' : 'False start'; show = say; break;
    case 'early': say = 'Early'; show = 'Early: hit before the cue'; break;
    case 'void': say = 'No prep'; show = 'No prep seen: rep void'; break;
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
  let baseline = null, d0 = null, deadline = null, blocksDone = 0;
  try { wake = await navigator.wakeLock.request('screen'); } catch { wake = null; }
  try {
    show('calib');
    calUi('Starting camera and microphone…');
    await startAudio();
    await startCamera(S.pos === 'front' ? 'user' : S.sideCam);
    await calibrate();

    // baseline
    show('run');
    const T = TESTS[S.test];
    const head = t => { $('runHead').textContent = `${S.pos === 'front' ? 'Front' : 'Side'} · ${T.label} · ${t}`; };
    counters([]);
    $('dlRun').textContent = 'baseline';
    await speak(`Baseline. Ten reps, all go.`);
    const bl = [];
    let tries = 0;
    while (bl.length < CFG.baselineReps) {
      head(`Baseline ${bl.length + 1} of ${CFG.baselineReps}`); $('runTime').textContent = '';
      if (++tries > 25) throw new Error('Baseline failed: too many reps without a clean hit.');
      const r = await doRep({ phase: 'baseline', block: 0, deadline: null });
      if (!r) continue;
      reps.push(r);
      if (r.result === 'ok') bl.push(r.rt);
    }
    baseline = Math.round(median(bl));
    const saved = db.keys[keyOf()] && db.keys[keyOf()].deadline;
    deadline = d0 = initialDeadline(baseline, saved);
    await speak(`Baseline ${baseline}. Deadline ${deadline}.`);

    for (let b = 1; b <= CFG.blocks; b++) {
      head(`Block ${b} of ${CFG.blocks}`);
      await speak(`Block ${b}`);
      const t0 = performance.now();
      while (performance.now() - t0 < CFG.blockSec * 1000) {
        const left = Math.max(0, CFG.blockSec - (performance.now() - t0) / 1000);
        $('runTime').textContent = `${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')} left`;
        $('dlRun').textContent = `${deadline} ms`;
        const r = await doRep({ phase: 'block', block: b, deadline });
        if (!r) continue;
        reps.push(r);
        if (r.cue === 'go' && (r.result === 'ontime' || r.result === 'late')) deadline = nextDeadline(deadline, r.result === 'ontime', baseline);
        counters(reps);
      }
      blocksDone = b;
      if (b < CFG.blocks) await rest(b);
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
  finish(reps, baseline, d0, deadline, blocksDone);
}

async function rest(b) {
  idle('Rest', '');
  await speak('Rest, sixty seconds.');
  const t0 = performance.now();
  for (;;) {
    const left = CFG.restSec - (performance.now() - t0) / 1000;
    if (left <= 0) break;
    $('cueText').textContent = `Rest ${Math.ceil(left)}`;
    $('runTime').textContent = '';
    if (Math.ceil(left) === 10 && !rest.said) { rest.said = true; speak('Take guard'); }
    try { await tick(250); } catch (e) { if (e !== SKIP) throw e; }
  }
  rest.said = false;
}

function counters(reps) {
  const bl = reps.filter(r => r.phase === 'block');
  $('cOn').textContent = bl.filter(r => r.result === 'ontime').length;
  $('cLate').textContent = bl.filter(r => r.result === 'late').length;
  $('cFalse').textContent = bl.filter(r => r.result === 'false' || r.result === 'early').length;
}

function finish(reps, baseline, d0, d1, blocksDone) {
  const blockReps = reps.filter(r => r.phase === 'block');
  db.reps.push(...reps);
  if (db.reps.length > 50000) db.reps.splice(0, db.reps.length - 50000);
  if (!baseline || blockReps.length < 10) {
    save(); stopMedia(); renderSetup(); show('setup'); return;
  }
  const s = summarize(reps, baseline);
  const T = TESTS[S.test];
  const rec = Object.assign({ ts: new Date().toISOString(), pos: S.pos, test: S.test, prepAction: T.prep ? S.prepAction : '', baseline, deadlineStart: d0, deadlineEnd: d1, blocks: blocksDone }, s);
  db.sessions.push(rec);
  const k = keyOf();
  db.keys[k] = db.keys[k] || {};
  if (!s.flagged) db.keys[k].deadline = d1;
  db.keys[k].baseline = baseline;
  save();
  stopMedia();

  $('sumHead').textContent = `${S.pos === 'front' ? 'Front' : 'Side'} · ${T.label}${T.prep ? ' · ' + S.prepAction : ''} · ${blocksDone} of ${CFG.blocks} blocks`;
  const rows = [
    ['Go on time', `${s.onTime} / ${s.goN} (${pct(s.onTime, s.goN)})`],
    ['Late', s.late],
    ['No-Go held', `${s.nogoOk} / ${s.nogoN} (${pct(s.nogoOk, s.nogoN)})`],
    ['False starts', `${s.nogoFalse + s.goFalse + s.early} (No-Go ${s.nogoFalse}, early ${s.early}, guessed ${s.goFalse})`],
    ['Median Go time', s.medianGo != null ? `${s.medianGo} ms` : '–'],
    ['Baseline', `${baseline} ms`],
    ['Slowing', s.slowing != null ? `${sgn(s.slowing)} ms${s.flagged ? ' (over +60: flagged)' : ''}` : '–'],
    ['Deadline', `${d0} → ${d1} ms`],
  ];
  if (s.medianStart) rows.push(['Median arm start', `${s.medianStart} ms`]);
  if (T.lunge) rows.push(['Arm first', `${s.armFirst} / ${s.armFirstN}`]);
  if (T.prep) rows.push(['Void (no prep seen)', s.voids]);
  $('sumList').innerHTML = rows.map(([a, b]) => `<div class="kv"><span>${a}</span><b>${b}</b></div>`).join('');
  $('sumNote').textContent = s.flagged
    ? `You slowed ${s.slowing} ms over today's baseline, so this session's deadline is discarded. Next session starts again from ${db.keys[k].deadline ? db.keys[k].deadline + ' ms' : 'the baseline'}.`
    : `Deadline saved: next session for this test starts at ${d1} ms.`;
  show('summary');
  if (S.pos === 'side') speak(`Done. Go on time ${pct(s.onTime, s.goN)}. No-Go held ${pct(s.nogoOk, s.nogoN)}. Slowing ${s.slowing} milliseconds.`);
}

// ---------- history ----------
function renderHistory() {
  const pos = S.histPos;
  const rows = db.sessions.filter(s => s.pos === pos).slice().reverse();
  $('histKey').textContent = `${rows.length} sessions`;
  const short = { arm: 'Arm', dis: 'Diseng', prep_arm: 'Prep+arm', lunge: 'Lunge', prep_lunge: 'Prep+lunge' };
  $('histTable').innerHTML = '<tr><th>Date</th><th>Test</th><th>Limit</th><th>Go</th><th>No-Go</th><th>Slow</th></tr>' +
    rows.map(s => `<tr><td>${new Date(s.ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</td><td>${short[s.test] || s.test}</td><td>${s.deadlineEnd}</td><td>${pct(s.onTime, s.goN)}</td><td>${pct(s.nogoOk, s.nogoN)}</td><td class="${s.flagged ? 'flag' : ''}">${sgn(s.slowing)}${s.flagged ? ' !' : ''}</td></tr>`).join('');
  document.querySelectorAll('.seg[data-key=histPos] button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === pos)));
}

function exportCsv() {
  const blob = new Blob([toCsv(db.reps)], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `gonogo-reps-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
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
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

// test hook (used by the headless check only)
window.__gng = { CAL: () => CAL, A, CAM, S };
