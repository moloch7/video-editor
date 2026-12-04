// 匯出：一格一格產生畫面、混合聲音，邊做邊寫進檔案（長影片也不會吃光記憶體）
import {
  Input, ALL_FORMATS, BlobSource, CanvasSink, AudioBufferSink,
  Output, Mp4OutputFormat, WavOutputFormat, StreamTarget, BufferTarget, CanvasSource, AudioBufferSource, canEncodeVideo, canEncodeAudio,
} from './vendor/mediabunny.min.mjs';
import { drawVisual, drawTitle, drawSubtitle, compose, drawOverlay, drawLogo } from './render.js';

export const AR = 48000;
const abortErr = () => new DOMException('已取消', 'AbortError');

export async function aacSupported(bitrate) {
  try { return await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: AR, bitrate }); } catch (e) { return false; }
}
export async function codecSupported(codec, width, height, bitrate) {
  try { return await canEncodeVideo(codec, { width, height, bitrate }); } catch (e) { return false; }
}

/* ---------- 立體聲重新取樣到 48kHz ---------- */
class StereoResampler {
  constructor(rate) { this.r = rate / AR; this.pos = 1; this.tl = 0; this.tr = 0; }
  process(L, R) {
    if (Math.abs(this.r - 1) < 1e-6) return [L, R];
    const n = L.length, al = new Float32Array(n + 1), ar = new Float32Array(n + 1);
    al[0] = this.tl; ar[0] = this.tr; al.set(L, 1); ar.set(R, 1);
    const cap = Math.ceil((n + 1) / this.r) + 2, ol = new Float32Array(cap), or = new Float32Array(cap);
    let k = 0, p = this.pos;
    while (p < n) { const i = Math.floor(p), f = p - i; ol[k] = al[i] + (al[i + 1] - al[i]) * f; or[k] = ar[i] + (ar[i + 1] - ar[i]) * f; k++; p += this.r; }
    this.pos = p - n; this.tl = al[n]; this.tr = ar[n];
    return [ol.subarray(0, k), or.subarray(0, k)];
  }
}

/* ---------- 一段原始聲音（解碼 → 48kHz 立體聲） ---------- */
class ClipAudio {
  constructor(sink, tIn, tOut) { this.it = sink ? sink.buffers(tIn, tOut) : null; this.tIn = tIn; this.tOut = tOut; this.q = []; this.qLen = 0; this.done = !sink; this.rs = null; this.expect = tIn; }
  push(L, R) { if (L.length) { this.q.push([L, R]); this.qLen += L.length; } }
  async fill(n) {
    while (this.qLen < n && !this.done) {
      const r = await this.it.next();
      if (r.done) { this.done = true; break; }
      const { buffer: b, timestamp: ts } = r.value, sr = b.sampleRate, len = b.length;
      let a = 0, e = len;
      if (ts < this.tIn) a = Math.min(len, Math.round((this.tIn - ts) * sr));
      if (ts + len / sr > this.tOut) e = Math.max(a, Math.round((this.tOut - ts) * sr));
      if (e <= a) continue;
      const start = ts + a / sr;
      if (start - this.expect > 0.03) { const gap = Math.round((start - this.expect) * AR); this.push(new Float32Array(gap), new Float32Array(gap)); }
      const c0 = b.getChannelData(0).subarray(a, e), c1 = b.numberOfChannels > 1 ? b.getChannelData(1).subarray(a, e) : c0;
      if (!this.rs) this.rs = new StereoResampler(sr);
      const [L, R] = this.rs.process(Float32Array.from(c0), Float32Array.from(c1));
      this.push(L, R);
      this.expect = ts + e / sr;
    }
  }
  /** 拿 n 個樣本，不夠的補 0 */
  take(n) {
    const L = new Float32Array(n), R = new Float32Array(n); let o = 0;
    while (o < n && this.q.length) {
      const [l, r] = this.q[0], k = Math.min(n - o, l.length);
      L.set(l.subarray(0, k), o); R.set(r.subarray(0, k), o); o += k;
      if (k === l.length) this.q.shift(); else this.q[0] = [l.subarray(k), r.subarray(k)];
      this.qLen -= k;
    }
    return [L, R];
  }
  async close() { try { if (this.it && this.it.return) await this.it.return(); } catch (e) {} }
}

/* ---------- 變速但不變調（WSOLA） ---------- */
export class Stretch {
  constructor(speed) {
    this.sp = speed; this.N = 2048; this.Hs = 1024; this.S = 384;
    this.win = new Float32Array(this.N); for (let i = 0; i < this.N; i++) this.win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / this.N);
    this.L = new Float32Array(0); this.R = new Float32Array(0); this.base = 0;
    this.pa = 0; this.prev = -1;
    this.ovL = new Float32Array(this.N); this.ovR = new Float32Array(this.N);
    this.outL = []; this.outR = []; this.outLen = 0;
  }
  feed(l, r) {
    const nl = new Float32Array(this.L.length + l.length); nl.set(this.L); nl.set(l, this.L.length); this.L = nl;
    const nr = new Float32Array(this.R.length + r.length); nr.set(this.R); nr.set(r, this.R.length); this.R = nr;
    while (Math.round(this.pa) + this.S + this.N <= this.base + this.L.length) this.frame();
  }
  frame() {
    const N = this.N, Hs = this.Hs, S = this.S, L = this.L, R = this.R, b = this.base;
    const nominal = Math.round(this.pa);
    let pos = nominal;
    if (this.prev >= 0) {
      const tgt = this.prev + Hs, M = N / 2;
      let best = -Infinity;
      for (let d = -S; d <= S; d += 4) {
        const p = nominal + d; if (p < b) continue;
        let c = 0, e = 1e-9;
        for (let i = 0; i < M; i += 4) { const x = L[p - b + i] + R[p - b + i], y = L[tgt - b + i] + R[tgt - b + i]; c += x * y; e += x * x; }
        const sc = c / Math.sqrt(e); if (sc > best) { best = sc; pos = p; }
      }
    }
    const o = pos - b;
    for (let i = 0; i < N; i++) { const w = this.win[i]; this.ovL[i] += (L[o + i] || 0) * w; this.ovR[i] += (R[o + i] || 0) * w; }
    this.outL.push(this.ovL.slice(0, Hs)); this.outR.push(this.ovR.slice(0, Hs)); this.outLen += Hs;
    this.ovL.copyWithin(0, Hs); this.ovL.fill(0, N - Hs); this.ovR.copyWithin(0, Hs); this.ovR.fill(0, N - Hs);
    this.prev = pos; this.pa += Hs * this.sp;
    const keep = Math.min(pos, Math.round(this.pa)) - S - 8 - b;
    if (keep > 65536) { this.L = this.L.slice(keep); this.R = this.R.slice(keep); this.base += keep; }
  }
  flush() { const z = new Float32Array(this.N + this.S * 2); this.feed(z, z); }
  take(n) {
    const L = new Float32Array(n), R = new Float32Array(n); let o = 0;
    while (o < n && this.outL.length) {
      const l = this.outL[0], r = this.outR[0], k = Math.min(n - o, l.length);
      L.set(l.subarray(0, k), o); R.set(r.subarray(0, k), o); o += k;
      if (k === l.length) { this.outL.shift(); this.outR.shift(); } else { this.outL[0] = l.subarray(k); this.outR[0] = r.subarray(k); }
      this.outLen -= k;
    }
    return [L, R];
  }
}

/* 主軌上的一段影片聲音（可變速） */
class ClipSource {
  constructor(sink, tIn, tOut, speed) { this.ca = new ClipAudio(sink, tIn, tOut); this.st = Math.abs(speed - 1) > 1e-3 ? new Stretch(speed) : null; this.flushed = false; }
  async read(n) {
    if (!this.st) { await this.ca.fill(n); return this.ca.take(n); }
    while (this.st.outLen < n && !this.flushed) {
      await this.ca.fill(8192);
      if (this.ca.qLen) { const k = Math.min(8192, this.ca.qLen); const [l, r] = this.ca.take(k); this.st.feed(l, r); }
      else if (this.ca.done) { this.st.flush(); this.flushed = true; }
    }
    return this.st.take(n);
  }
  close() { return this.ca.close(); }
}
/* 背景音樂（可重複播放） */
class MusicSource {
  constructor(sink, tIn, tOut, offset) { this.sink = sink; this.tIn = tIn; this.tOut = tOut; this.len = Math.max(1, Math.round((tOut - tIn) * AR)); this.pos = 0; this.ca = null; this.offset = offset || 0; }
  async read(n) {
    const L = new Float32Array(n), R = new Float32Array(n); let o = 0;
    while (o < n) {
      if (!this.ca) { const st = this.tIn + this.offset; this.pos = Math.round(this.offset * AR); this.offset = 0; this.ca = new ClipAudio(this.sink, st, this.tOut); }
      const k = Math.min(n - o, this.len - this.pos);
      if (k > 0) { await this.ca.fill(k); const [l, r] = this.ca.take(k); L.set(l, o); R.set(r, o); o += k; this.pos += k; }
      if (this.pos >= this.len) { await this.ca.close(); this.ca = null; }
    }
    return [L, R];
  }
  close() { return this.ca && this.ca.close(); }
}
const fadeGain = (tl, dur, fi, fo) => Math.max(0, Math.min(1, fi > 0 ? tl / fi : 1, fo > 0 ? (dur - tl) / fo : 1));

/**
 * opt: { width, height, fps, codec, bitrate, audioBitrate, burnSubs, subStyle, fileName }
 * proj: { items, music, assets: Map(id -> {id, file}), subs, duck: {rate, data} }
 */
export async function exportVideo(proj, opt, onProgress, signal, preOpened) {
  const W = opt.width, H = opt.height, fps = opt.fps;
  const total = proj.items.reduce((a, it) => Math.max(a, it.start + it.dur), 0);
  const totalFrames = Math.round(total * fps);
  if (!totalFrames) throw new Error('時間軸是空的');

  const writable = preOpened && preOpened.writable;
  const target = writable ? new StreamTarget(writable, { chunked: true }) : new BufferTarget();
  const audioOnly = !!opt.audioOnly, aac = await aacSupported(opt.audioBitrate);
  const format = audioOnly && !aac ? new WavOutputFormat() : new Mp4OutputFormat({ fastStart: writable ? false : 'in-memory' });
  const output = new Output({ format, target });

  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { alpha: false });
  let vSrc = null;
  if (!audioOnly) { vSrc = new CanvasSource(canvas, { codec: opt.codec, bitrate: opt.bitrate, keyFrameInterval: 2, latencyMode: 'quality' }); output.addVideoTrack(vSrc, { frameRate: fps }); }
  let aSrc = null;
  if (audioOnly && !aac) { aSrc = new AudioBufferSource({ codec: 'pcm-s16' }); output.addAudioTrack(aSrc); }
  else if (aac) { aSrc = new AudioBufferSource({ codec: 'aac', bitrate: opt.audioBitrate }); output.addAudioTrack(aSrc); }
  else if (await canEncodeAudio('opus').catch(() => false)) { aSrc = new AudioBufferSource({ codec: 'opus', bitrate: Math.min(opt.audioBitrate, 256000) }); output.addAudioTrack(aSrc); }
  await output.start();

  const inputs = new Map();
  const getIn = async (assetId) => {
    let r = inputs.get(assetId); if (r) return r;
    const a = proj.assets.get(assetId);
    const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(a.file) });
    const vt = await input.getPrimaryVideoTrack(), at = await input.getPrimaryAudioTrack();
    r = { input, vSink: null, aSink: null };
    if (vt && await vt.canDecode()) {
      const s = Math.min(W / vt.displayWidth, H / vt.displayHeight);
      r.vw = Math.max(2, Math.round(vt.displayWidth * s)); r.vh = Math.max(2, Math.round(vt.displayHeight * s));
      r.vSink = new CanvasSink(vt, { width: r.vw, height: r.vh, fit: 'fill' });
    }
    if (at && await at.canDecode()) r.aSink = new AudioBufferSink(at);
    inputs.set(assetId, r); return r;
  };

  /* ---- 聲音混音器：依時間軸位置把主軌和背景音樂混在一起 ---- */
  const items = proj.items, music = proj.music || [], duck = proj.duck;
  const bounds = items.map(it => [Math.round(it.start * AR), Math.round((it.start + it.dur) * AR)]);
  const mBounds = music.map(m => [Math.round(m.start * AR), Math.round((m.start + m.dur) * AR)]);
  const mainProv = new Map(), musProv = new Map();
  let mi = 0, emitted = 0;
  const duckAt = t => { if (!duck || !duck.data.length) return 0; const x = t * duck.rate, i = Math.floor(x); if (i >= duck.data.length - 1) return duck.data[duck.data.length - 1]; const f = x - i; return duck.data[i] * (1 - f) + duck.data[i + 1] * f; };
  async function mixTo(targetSample) {
    const n = targetSample - emitted; if (n <= 0) return;
    const ML = new Float32Array(n), MR = new Float32Array(n);
    let a = emitted;
    while (a < targetSample && mi < items.length) {
      const [s, e] = bounds[mi], it = items[mi];
      if (a < s) { a = s; continue; }
      const b = Math.min(targetSample, e);
      if (b > a && it.type === 'clip' && !it.muted && (it.volume ?? 1) > 0) {
        let p = mainProv.get(mi);
        if (p === undefined) { const src = await getIn(it.assetId); p = src.aSink ? new ClipSource(src.aSink, it.in, it.out, it.speed || 1) : null; mainProv.set(mi, p); }
        if (p) {
          const [l, r] = await p.read(b - a), vol = it.volume ?? 1;
          for (let j = 0; j < b - a; j++) { const g = vol * fadeGain((a + j - s) / AR, it.dur, it.fadeIn || 0, it.fadeOut || 0); ML[a - emitted + j] += l[j] * g; MR[a - emitted + j] += r[j] * g; }
        }
      }
      a = b;
      if (b >= e) { const p = mainProv.get(mi); if (p) await p.close(); mainProv.delete(mi); mi++; }
    }
    for (let k = 0; k < music.length; k++) {
      const [s, e] = mBounds[k], m = music[k];
      const a2 = Math.max(s, emitted), b2 = Math.min(e, targetSample);
      if (b2 <= a2) { if (e <= emitted && musProv.has(k)) { const p = musProv.get(k); if (p) await p.close(); musProv.set(k, null); } continue; }
      let p = musProv.get(k);
      if (p === undefined) { const src = await getIn(m.assetId); p = src.aSink ? new MusicSource(src.aSink, m.in, m.out, ((a2 - s) / AR) % Math.max(0.01, m.out - m.in)) : null; musProv.set(k, p); }
      if (!p) continue;
      const [l, r] = await p.read(b2 - a2), vol = m.volume ?? 0.5;
      for (let j = 0; j < b2 - a2; j++) {
        const t = (a2 + j) / AR, g = vol * fadeGain(t - m.start, m.dur, m.fadeIn || 0, m.fadeOut || 0) * (m.duck !== false ? 1 - (1 - (m.duckLevel ?? 0.25)) * duckAt(t) : 1);
        ML[a2 - emitted + j] += l[j] * g; MR[a2 - emitted + j] += r[j] * g;
      }
    }
    const ef = proj.endFade || 0, efStart = (total - ef) * AR;
    for (let j = 0; j < n; j++) {
      let gq = 1; if (ef > 0 && emitted + j > efStart) gq = Math.max(0, 1 - (emitted + j - efStart) / (ef * AR));
      ML[j] = Math.max(-1, Math.min(1, ML[j] * gq)); MR[j] = Math.max(-1, Math.min(1, MR[j] * gq));
    }
    if (aSrc) {
      const buf = new AudioBuffer({ length: n, numberOfChannels: 2, sampleRate: AR });
      buf.copyToChannel(ML, 0); buf.copyToChannel(MR, 1);
      await aSrc.add(buf);
    }
    emitted = targetSample;
  }

  let g = 0, si = 0;
  const subs = proj.subs || [], overlays = (proj.overlays || []).slice().sort((a, b) => a.start - b.start);
  const t0 = performance.now();
  const overlay = (t) => {
    for (const ov of overlays) if (t >= ov.start && t < ov.start + ov.dur) drawOverlay(ctx, ov, W, H, t - ov.start);
    if (proj.logo) drawLogo(ctx, proj.logo.img, proj.logo, W, H);
    const ef = proj.endFade || 0;
    if (ef > 0 && t > total - ef) { ctx.globalAlpha = Math.min(1, (t - (total - ef)) / ef); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1; }
    if (!opt.burnSubs || !subs.length) return;
    while (si < subs.length && subs[si].e <= t) si++;
    for (let k = si; k < subs.length && subs[k].s <= t; k++) if (subs[k].e > t) drawSubtitle(ctx, subs[k].text, W, H, opt.subStyle);
  };
  const report = () => { const p = g / totalFrames, el = (performance.now() - t0) / 1000; onProgress(p, el, p > 0.01 ? el / p - el : null); };

  /* 圖片與定格畫面 */
  const bitmaps = new Map();
  const getBitmap = async aid => { let b = bitmaps.get(aid); if (!b) { b = await createImageBitmap(proj.assets.get(aid).file); bitmaps.set(aid, b); } return b; };
  const stillSinks = new Map();
  const stillCache = new Map();
  const newCanvas = () => { const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d', { alpha: false }); x.fillStyle = '#000'; x.fillRect(0, 0, W, H); return [c, x]; };
  async function still(idx, side) {
    const key = idx + side; if (stillCache.has(key)) return stillCache.get(key);
    const it = items[idx], [c, x] = newCanvas(), tl = (it.tlOff || 0) + (side === 'first' ? 0 : it.dur), kd = it.kbDur || it.dur;
    if (it.type === 'title') drawTitle(x, it, W, H);
    else if (it.type === 'image') { const b = await getBitmap(it.assetId); drawVisual(x, b, b.width, b.height, W, H, it, tl, kd); }
    else {
      let ss = stillSinks.get(it.assetId);
      if (ss === undefined) { const src = await getIn(it.assetId); ss = null; if (src.vSink) { const vt = await src.input.getPrimaryVideoTrack(); ss = new CanvasSink(vt, { width: src.vw, height: src.vh, fit: 'fill' }); } stillSinks.set(it.assetId, ss); }
      if (ss) { const wc = await ss.getCanvas(side === 'first' ? it.in : Math.max(it.in, it.out - 0.04)); if (wc) drawVisual(x, wc.canvas, wc.canvas.width, wc.canvas.height, W, H, it, tl, it.dur); }
    }
    stillCache.set(key, c); if (stillCache.size > 6) stillCache.delete(stillCache.keys().next().value);
    return c;
  }
  const transOf = idx => {
    const it = items[idx]; if (!it || !it.trans || it.trans.type === 'none') return null;
    const prev = items[idx - 1], d = Math.min(it.trans.dur || 0.6, it.dur * 0.9, prev ? prev.dur * 0.9 : 1e9);
    return d > 0.04 ? { type: it.trans.type, d } : null;
  };
  const [liveC, liveX] = newCanvas();
  const [blackC] = newCanvas();

  if (audioOnly) {
    try {
      const totalS = Math.round(total * AR);
      for (let s0 = 0; s0 < totalS;) {
        if (signal.aborted) throw abortErr();
        s0 = Math.min(totalS, s0 + AR * 2); await mixTo(s0);
        const p = s0 / totalS, el = (performance.now() - t0) / 1000; onProgress(p, el, p > 0.01 ? el / p - el : null);
      }
      aSrc.close(); onProgress(1, (performance.now() - t0) / 1000, 0, '寫入檔案中…');
      await output.finalize();
    } catch (e) { try { await output.cancel(); } catch (x) {} throw e; }
    finally { for (const p of [...mainProv.values(), ...musProv.values()]) if (p) try { await p.close(); } catch (e) {} for (const r of inputs.values()) try { r.input.dispose && r.input.dispose(); } catch (e) {} }
    if (!writable) return { saved: 'download', blob: new Blob([target.buffer], { type: aac ? 'audio/mp4' : 'audio/wav' }) };
    return { saved: 'disk' };
  }
  try {
    for (let idx = 0; idx < items.length; idx++) {
      const it = items[idx];
      const f0 = Math.round(it.start * fps), f1 = Math.round((it.start + it.dur) * fps), n = f1 - f0;
      if (n <= 0) continue;
      let frames = null, src = null, bmp = null;
      if (it.type === 'clip') {
        src = await getIn(it.assetId);
        if (src.vSink) {
          const tIn = it.in, sp = it.speed || 1, tMax = it.out - 1e-3;
          frames = src.vSink.canvasesAtTimestamps((function* () { for (let k = 0; k < n; k++) yield Math.min(tMax, tIn + k / fps * sp + 1e-4); })());
        }
      } else if (it.type === 'image') bmp = await getBitmap(it.assetId);
      const tIn = transOf(idx), tOut = transOf(idx + 1);
      for (let k = 0; k < n; k++) {
        if (signal.aborted) throw abortErr();
        const t = g / fps, tl = t - it.start;
        const inT = tIn && tl < tIn.d / 2, outT = tOut && it.dur - tl < tOut.d / 2;
        const tgt = inT || outT ? liveX : ctx;
        tgt.fillStyle = '#000'; tgt.fillRect(0, 0, W, H);
        if (it.type === 'title') drawTitle(tgt, it, W, H);
        else if (it.type === 'image') drawVisual(tgt, bmp, bmp.width, bmp.height, W, H, it, tl + (it.tlOff || 0), it.kbDur || it.dur);
        else if (frames) { const r = await frames.next(); const wc = r.value; if (wc) drawVisual(tgt, wc.canvas, src.vw, src.vh, W, H, it, tl, it.dur); }
        if (inT) { const A = idx > 0 ? await still(idx - 1, 'last') : blackC; compose(ctx, A, liveC, 0.5 + tl / tIn.d, tIn.type, W, H); }
        else if (outT) { const B = await still(idx + 1, 'first'); compose(ctx, liveC, B, 0.5 - (it.dur - tl) / tOut.d, tOut.type, W, H); }
        overlay(t);
        await vSrc.add(t, 1 / fps);
        g++;
        if (g % fps === 0 || g === totalFrames) { await mixTo(Math.round(g / fps * AR)); report(); }
      }
      if (frames && frames.return) await frames.return();
    }
    await mixTo(Math.round(totalFrames / fps * AR));
    if (vSrc) vSrc.close(); if (aSrc) aSrc.close();
    onProgress(1, (performance.now() - t0) / 1000, 0, '寫入檔案中…');
    await output.finalize();
  } catch (e) {
    try { await output.cancel(); } catch (x) {}
    throw e;
  } finally {
    for (const p of [...mainProv.values(), ...musProv.values()]) if (p) try { await p.close(); } catch (e) {}
    for (const r of inputs.values()) try { r.input.dispose && r.input.dispose(); } catch (e) {}
    for (const b of bitmaps.values()) try { b.close(); } catch (e) {}
  }
  if (!writable) return { saved: 'download', blob: new Blob([target.buffer], { type: 'video/mp4' }) };
  return { saved: 'disk' };
}
