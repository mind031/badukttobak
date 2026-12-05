/* 바둑또박 로봇 두뇌
 * - 사람처럼 두는 신경망: KataGo b18c384nbt-humanv0 (MIT), 급수별로 그 급수 사람처럼 둠
 * - 작은 신경망: KataGo g170-b6c96 (MIT), 힌트·죽은 돌 찾기·쉴 때 판단
 * - 신경망 계산 코드: web-katrain (MIT) 을 묶은 katann.js
 * 무게는 8비트로 줄인 .ttbk 파일 (원본과 고르는 수가 98% 이상 같음)
 */
(function () {
  'use strict';
  const BASE = (document.currentScript && document.currentScript.src || location.href).replace(/[^/]*$/, '');
  const FILES = {
    tf: BASE + 'tf.min.js',
    wasm: BASE + 'tf-backend-wasm.min.js',
    nn: BASE + 'katann.js',
    small: { url: BASE + 'small-v1.ttbk', bytes: 1067444 },
    human: { url: BASE + 'human-v1.ttbk', bytes: 27356728 },
  };
  const CACHE = 'ttobak-ai-v1';

  // ---------- 급수 ----------
  // 9d=1 ... 1d=9, 1k=10 ... 20k=29 (KataGo 사람 신경망의 급수 번호)
  const LEVELS = [];
  LEVELS.push({ id: 'ai-30k', name: '30급', rank: 'rank_20k', temp: 1.7, wild: .14 });
  LEVELS.push({ id: 'ai-25k', name: '25급', rank: 'rank_20k', temp: 1.3, wild: .06 });
  for (let k = 20; k >= 1; k--) LEVELS.push({ id: 'ai-' + k + 'k', name: k + '급', rank: 'rank_' + k + 'k', temp: 1 });
  for (let d = 1; d <= 9; d++) LEVELS.push({ id: 'ai-' + d + 'd', name: d + '단', rank: 'rank_' + d + 'd', temp: d >= 7 ? .7 : 1 });
  const levelOf = id => LEVELS.find(l => l.id === id) || null;

  // ---------- 불러오기 ----------
  const state = { small: 'idle', human: 'idle', progress: { small: 0, human: 0 }, backend: '', error: '' };
  const listeners = new Set();
  const emit = () => listeners.forEach(f => { try { f(state); } catch (e) {} });
  const loadScript = src => new Promise((res, rej) => {
    if ([...document.scripts].some(s => s.src === src)) return res();
    const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('script ' + src)); document.head.appendChild(s);
  });
  let tfReady = null;
  function ensureTf() {
    if (tfReady) return tfReady;
    tfReady = (async () => {
      await loadScript(FILES.tf);
      await loadScript(FILES.nn);
      const tf = window.tf;
      let ok = false;
      try {
        if (await tf.setBackend('webgl')) {
          await tf.ready();
          // 아이패드 등에서 32비트 계산이 되는지 확인 (16비트면 신경망이 흐려짐)
          ok = tf.env().getBool('WEBGL_RENDER_FLOAT32_ENABLED');
        }
      } catch (e) { ok = false; }
      if (!ok) {
        try {
          await loadScript(FILES.wasm);
          tf.wasm.setWasmPaths(BASE);
          ok = await tf.setBackend('wasm'); await tf.ready();
        } catch (e) { ok = false; }
      }
      if (!ok) { await tf.setBackend('cpu'); await tf.ready(); }
      state.backend = tf.getBackend();
      return tf;
    })();
    tfReady.catch(() => { tfReady = null; });
    return tfReady;
  }
  async function fetchBytes(key) {
    const f = FILES[key];
    let cache = null;
    try { cache = await caches.open(CACHE); const hit = await cache.match(f.url); if (hit) return new Uint8Array(await hit.arrayBuffer()); } catch (e) { cache = null; }
    const res = await fetch(f.url);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const total = +res.headers.get('content-length') || f.bytes;
    let buf;
    if (res.body && res.body.getReader) {
      const reader = res.body.getReader(), parts = []; let got = 0;
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        parts.push(value); got += value.length;
        state.progress[key] = Math.min(.99, got / total); emit();
      }
      buf = new Uint8Array(got); let o = 0; for (const p of parts) { buf.set(p, o); o += p.length; }
    } else buf = new Uint8Array(await res.arrayBuffer());
    try { if (cache) await cache.put(f.url, new Response(buf.slice().buffer, { headers: { 'content-type': 'application/octet-stream' } })); } catch (e) {}
    return buf;
  }
  function unpackTtbk(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== 'TTBK') throw new Error('bad file');
    const hl = dv.getUint32(4, true);
    const head = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + hl)));
    const start = 8 + hl + ((4 - ((4 + hl) % 4)) % 4);
    const ab = bytes.buffer.slice(bytes.byteOffset + start, bytes.byteOffset + bytes.byteLength);
    const BLK = 256;
    const walk = v => {
      if (v && v.__f) return new Float32Array(ab, v.o, v.n).slice();
      if (v && v.__q) {
        const nb = Math.ceil(v.n / BLK), sc = new Float32Array(ab, v.o, nb), q = new Int8Array(ab, v.o + nb * 4, v.n), out = new Float32Array(v.n);
        for (let i = 0; i < v.n; i++) out[i] = q[i] * sc[(i / BLK) | 0];
        return out;
      }
      if (Array.isArray(v)) return v.map(walk);
      if (v && typeof v === 'object') { const o = {}; for (const k in v) o[k] = walk(v[k]); return o; }
      return v;
    };
    return walk(head);
  }
  const models = {};
  const loading = {};
  function ensure(key) {
    if (models[key]) return Promise.resolve(models[key]);
    if (loading[key]) return loading[key];
    state[key] = 'loading'; state.progress[key] = 0; emit();
    loading[key] = (async () => {
      const [tf, bytes] = await Promise.all([ensureTf(), fetchBytes(key)]);
      state.progress[key] = 1; emit();
      await new Promise(r => setTimeout(r, 30));
      const model = new window.KataNN.KataGoModelV8Tf(unpackTtbk(bytes));
      models[key] = { model, meta: !!model.metaEncoder, tf };
      // 한 번 돌려서 준비 (첫 계산이 느림)
      await evalNet(key, { b: new Array(81).fill(0), n: 9, pla: 1, ko: -1, komi: 6.5, hist: [] }, 'rank_10k');
      state[key] = 'ready'; emit();
      return models[key];
    })();
    loading[key].catch(e => { state[key] = 'error'; state.error = String(e && e.message || e); loading[key] = null; emit(); });
    return loading[key];
  }

  // ---------- 판 → 신경망 입력 ----------
  function groups(b, n) {
    const libs = new Int16Array(n * n), seen = new Uint8Array(n * n);
    for (let i = 0; i < n * n; i++) {
      if (!b[i] || seen[i]) continue;
      const c = b[i], st = [i], L = new Set(); seen[i] = 1;
      for (let k = 0; k < st.length; k++) {
        const s = st[k], r = (s / n) | 0, x = s % n, nb = [];
        if (r > 0) nb.push(s - n); if (r < n - 1) nb.push(s + n); if (x > 0) nb.push(s - 1); if (x < n - 1) nb.push(s + 1);
        for (const t of nb) { if (!b[t]) L.add(t); else if (b[t] === c && !seen[t]) { seen[t] = 1; st.push(t); } }
      }
      for (const s of st) libs[s] = L.size;
    }
    return libs;
  }
  function inputs(st) {
    const { b, n, pla, ko, komi } = st, opp = 3 - pla, C = 22;
    const bin = new Float32Array(n * n * C), glob = new Float32Array(19), libs = groups(b, n);
    for (let i = 0; i < n * n; i++) {
      const p = i * C; bin[p] = 1;
      if (b[i] === pla) bin[p + 1] = 1; else if (b[i] === opp) bin[p + 2] = 1;
      if (b[i] && libs[i] >= 1 && libs[i] <= 3) bin[p + 2 + libs[i]] = 1;
    }
    if (ko >= 0) bin[ko * C + 6] = 1;
    const h = st.hist || []; let want = opp;
    for (let k = 0; k < 5; k++) {
      const m = h[h.length - 1 - k];
      if (!m || m.c !== want) break;
      if (m.i < 0) glob[k] = 1; else bin[m.i * C + 9 + k] = 1;
      want = 3 - want;
    }
    glob[5] = (pla === 2 ? komi : -komi) / 20;
    glob[9] = 1; glob[10] = 1; // 집 계가 (한국·일본식)
    return { bin, glob };
  }
  async function evalNet(key, st, rank) {
    const m = models[key], tf = m.tf, n = st.n, { bin, glob } = inputs(st);
    const sp = tf.tensor4d(bin, [1, n, n, 22]), gl = tf.tensor2d(glob, [1, 19]);
    let meta = null;
    if (m.meta) {
      const row = window.KataNN.humanSlMetadataRow({ profile: rank || 'rank_9d', nextPlayer: st.pla === 1 ? 'black' : 'white', boardArea: n * n });
      meta = tf.tensor2d(row, [1, row.length]);
    }
    const out = m.model.forward(sp, gl, meta || undefined);
    try {
      const [pol, pass, val, sv, own] = await Promise.all([out.policy.data(), out.policyPass.data(), out.value.data(), out.scoreValue.data(), out.ownership.data()]);
      const Cp = out.policy.shape[3], Cq = out.policyPass.shape[1];
      const logits = new Float32Array(n * n + 1);
      for (let i = 0; i < n * n; i++) logits[i] = pol[i * Cp];
      logits[n * n] = pass[0 * Cq];
      const mx = Math.max(val[0], val[1], val[2]), e = [0, 1, 2].map(k => Math.exp(val[k] - mx)), s = e[0] + e[1] + e[2];
      const ownB = new Float32Array(n * n); // +1 = 흑 집
      for (let i = 0; i < n * n; i++) { const o = Math.tanh(own[i]); ownB[i] = st.pla === 1 ? o : -o; }
      return { logits, win: e[0] / s, loss: e[1] / s, lead: sv[2] * 20, own: ownB };
    } finally {
      Object.values(out).forEach(t => t.dispose()); sp.dispose(); gl.dispose(); meta && meta.dispose();
    }
  }

  // ---------- 둘 수 있는 자리 ----------
  function tryPlay(b, n, i, c, ko) {
    if (b[i] || i === ko) return null;
    const nb = b.slice(); nb[i] = c;
    const o = 3 - c, near = t => { const r = (t / n) | 0, x = t % n, a = []; if (r > 0) a.push(t - n); if (r < n - 1) a.push(t + n); if (x > 0) a.push(t - 1); if (x < n - 1) a.push(t + 1); return a; };
    const grp = s0 => { const col = nb[s0], st = [s0], seen = new Set([s0]); let lib = 0; const L = new Set();
      for (let k = 0; k < st.length; k++) for (const t of near(st[k])) { if (!nb[t]) L.add(t); else if (nb[t] === col && !seen.has(t)) { seen.add(t); st.push(t); } }
      return { st, lib: L.size }; };
    let cap = 0;
    for (const t of near(i)) if (nb[t] === o) { const g = grp(t); if (!g.lib) { g.st.forEach(s => nb[s] = 0); cap += g.st.length; } }
    if (!grp(i).lib) return null;
    return { cap };
  }
  function isOwnEye(b, n, i, c) {
    const r = (i / n) | 0, x = i % n, a = [];
    if (r > 0) a.push(i - n); if (r < n - 1) a.push(i + n); if (x > 0) a.push(i - 1); if (x < n - 1) a.push(i + 1);
    return a.every(t => b[t] === c);
  }
  function policy(st, e, temp) {
    const { b, n, pla, ko } = st, mv = [];
    for (let i = 0; i < n * n; i++) if (!b[i] && tryPlay(b, n, i, pla, ko)) mv.push({ i, l: e.logits[i] });
    mv.push({ i: -1, l: e.logits[n * n] });
    const t = temp || 1, mx = Math.max(...mv.map(m => m.l)); let s = 0;
    for (const m of mv) { m.p = Math.exp((m.l - mx) / t); s += m.p; }
    for (const m of mv) m.p /= s;
    return mv.sort((a, b) => b.p - a.p);
  }
  const pick = arr => { let r = Math.random() * arr.reduce((a, m) => a + m.p, 0); for (const m of arr) { r -= m.p; if (r <= 0) return m; } return arr[arr.length - 1]; };

  // ---------- 로봇 한 수 ----------
  // st: { b, n, pla, ko, komi, hist, passes }
  async function robotMove(st, levelId) {
    const L = levelOf(levelId) || LEVELS[10];
    await ensure('human');
    const e = await evalNet('human', st, L.rank);
    const mv = policy(st, e, 1);
    const top = mv[0];
    // 쉬기: 사람 신경망이 쉬자고 하거나, 상대가 쉬었고 작은 신경망도 쉬자고 할 때
    if (top.i < 0 && top.p > .35) return -1;
    if (st.passes === 1 && models.small) {
      const es = await evalNet('small', st);
      const ps = policy(st, es, 1);
      if (ps[0].i < 0) return -1;
    }
    let cand = mv.filter(m => m.i >= 0 && !isOwnEye(st.b, st.n, m.i, st.pla));
    if (!cand.length) return -1;
    if (L.wild && Math.random() < L.wild) {
      const pool = cand.slice(0, 30);
      return pool[Math.floor(Math.random() * pool.length)].i;
    }
    // 아주 드문 수는 빼고 (사람도 거의 안 두는 수)
    const mx = cand[0].p;
    cand = cand.filter(m => m.p >= mx * .01).map(m => ({ i: m.i, p: Math.pow(m.p, 1 / L.temp) }));
    return pick(cand).i;
  }
  // ---------- 힌트 ----------
  async function hint(st) {
    await ensure('small');
    const e = await evalNet('small', st);
    const mv = policy(st, e, 1);
    const best = mv.find(m => m.i < 0 || !isOwnEye(st.b, st.n, m.i, st.pla));
    return best ? best.i : -1;
  }
  // ---------- 집 판단 (+1 흑, -1 백) ----------
  async function ownership(st) {
    await ensure('small');
    const e = await evalNet('small', st);
    return { own: e.own, lead: st.pla === 1 ? e.lead : -e.lead };
  }

  window.TTAI = {
    LEVELS, levelOf, state, ensure, robotMove, hint, ownership,
    onChange(f) { listeners.add(f); return () => listeners.delete(f); },
    ready(key) { return !!models[key]; },
    sizeMB: Math.round(FILES.human.bytes / 1e6),
  };
})();
