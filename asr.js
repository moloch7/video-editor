// 自動字幕引擎（沿用「字幕稿產生器」）：抽音軌 → 本機 Whisper 或雲端 API → 原始片段
import { Input, ALL_FORMATS, BlobSource, AudioBufferSink } from './vendor/mediabunny.min.mjs';
import { ENV_RATE } from './analyze.js';
import { speechThr } from './subcheck.js';

export const SR = 16000;
export const SVC = {
  groq: ['https://api.groq.com/openai/v1/audio/transcriptions', 'whisper-large-v3'],
  openai: ['https://api.openai.com/v1/audio/transcriptions', 'whisper-1'],
};
const abortErr = () => new DOMException('已停止', 'AbortError');

/* ---------- 音訊：串流讀檔，不整個載入 ---------- */
class Pcm {
  constructor() { this.ch = []; this.len = 0; this.C = SR * 30; this.cur = null; this.fill = 0; }
  push(x) { let o = 0; while (o < x.length) { if (!this.cur || this.fill === this.C) { this.cur = new Float32Array(this.C); this.ch.push(this.cur); this.fill = 0; } const n = Math.min(this.C - this.fill, x.length - o); this.cur.set(x.subarray(o, o + n), this.fill); this.fill += n; o += n; this.len += n; } }
  pad(n) { while (n > 0) { const k = Math.min(n, SR * 10); this.push(new Float32Array(k)); n -= k; } }
  read(a, b) { a = Math.max(0, a); b = Math.min(this.len, b); const out = new Float32Array(Math.max(0, b - a)); let p = 0; while (a < b) { const ci = Math.floor(a / this.C), off = a % this.C, n = Math.min(this.C - off, b - a); out.set(this.ch[ci].subarray(off, off + n), p); p += n; a += n; } return out; }
}
class Resampler {
  constructor(rate) { this.r = rate / SR; this.pos = 1; this.tail = 0; this.y1 = 0; this.y2 = 0; this.a = this.r > 1.2 ? 1 - Math.exp(-2 * Math.PI * 7200 / rate) : 1; }
  process(x) {
    if (this.a < 1) { let y1 = this.y1, y2 = this.y2; const a = this.a; for (let i = 0; i < x.length; i++) { y1 += a * (x[i] - y1); y2 += a * (y1 - y2); x[i] = y2; } this.y1 = y1; this.y2 = y2; }
    const arr = new Float32Array(x.length + 1); arr[0] = this.tail; arr.set(x, 1);
    const out = new Float32Array(Math.ceil(arr.length / this.r) + 2); let k = 0, p = this.pos;
    while (p < arr.length - 1) { const i = Math.floor(p), f = p - i; out[k++] = arr[i] + (arr[i + 1] - arr[i]) * f; p += this.r; }
    this.pos = p - (arr.length - 1); this.tail = arr[arr.length - 1]; return out.subarray(0, k);
  }
}
async function extract(file, onp, signal) {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new Error('這支影片沒有聲音，無法產生字幕');
    if (!(await track.canDecode())) throw new Error('瀏覽器無法讀取這個音訊格式（' + (track.codec || '未知') + '），請改用最新版 Chrome / Edge');
    let dur = 0; try { dur = await input.computeDuration(); } catch (e) {}
    const pcm = new Pcm(); let rs = null;
    for await (const wb of new AudioBufferSink(track).buffers()) {
      if (signal.aborted) throw abortErr();
      const buf = wb.buffer; if (!rs) rs = new Resampler(buf.sampleRate);
      const expect = Math.round(wb.timestamp * SR); if (expect - pcm.len > SR * 0.1) pcm.pad(expect - pcm.len);
      const n = buf.length, chs = buf.numberOfChannels, mono = new Float32Array(n);
      for (let c = 0; c < chs; c++) { const d = buf.getChannelData(c); for (let i = 0; i < n; i++) mono[i] += d[i]; }
      if (chs > 1) for (let i = 0; i < n; i++) mono[i] /= chs;
      pcm.push(rs.process(mono));
      if (dur) onp(Math.min(1, (wb.timestamp + wb.duration) / dur));
    }
    return pcm;
  } finally { try { input.dispose && input.dispose(); } catch (e) {} }
}
function findCut(pcm, target, back = SR * 10) {
  if (target >= pcm.len) return pcm.len;
  const a = Math.max(0, target - back), seg = pcm.read(a, target), F = SR * 0.02, W = 20, frames = Math.floor(seg.length / F), e = new Float64Array(frames);
  for (let f = 0; f < frames; f++) { let s = 0; for (let i = f * F; i < (f + 1) * F; i++) s += seg[i] * seg[i]; e[f] = s; }
  let best = target, bv = Infinity;
  for (let f = 0; f + W <= frames; f++) { let s = 0; for (let q = f; q < f + W; q++) s += e[q]; if (s <= bv) { bv = s; best = a + (f + W / 2) * F; } }
  return Math.round(best);
}
function blocks(pcm, size, start = 0) {
  const out = []; let a = start;
  while (a < pcm.len) { let b = a + size + SR * 30 >= pcm.len ? pcm.len : findCut(pcm, a + size); if (b <= a + SR) b = Math.min(pcm.len, a + size); out.push([a, b]); a = b; }
  return out;
}
const sleep = (ms, signal) => new Promise((res, rej) => { const t = setTimeout(res, ms); signal.addEventListener('abort', () => { clearTimeout(t); rej(abortErr()); }, { once: true }); });

/* ---------- 偵測顯示卡 ---------- */
let gpu = null;
export const gpuReady = (async () => {
  try { if (navigator.gpu) { const ad = await navigator.gpu.requestAdapter(); if (ad) gpu = { f16: ad.features.has('shader-f16') }; } } catch (e) {}
  return gpu;
})();

/* ---------- 本機 Whisper（背景執行緒） ---------- */
let worker = null, workerKey = '', pending = null;
const WORKER_SRC = `import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';
try { await caches.open('vedit-probe'); } catch (e) { env.useBrowserCache = false; env.useWasmCache = false; }
let asr = null;
self.onmessage = async (e) => { const m = e.data; try {
  if (m.type === 'load') { asr = await pipeline('automatic-speech-recognition', m.model, { device: m.device, dtype: m.dtype, progress_callback: (p) => self.postMessage({ type: 'dl', p }) }); self.postMessage({ type: 'ready' }); }
  else if (m.type === 'run') { const opt = { language: 'chinese', task: 'transcribe', return_timestamps: true }; if (m.audio.length > 16000 * 29) { opt.chunk_length_s = 30; opt.stride_length_s = 5; } const o = await asr(m.audio, opt); self.postMessage({ type: 'result', chunks: o.chunks || [{ timestamp: [0, null], text: o.text || '' }] }); }
} catch (err) { self.postMessage({ type: 'error', msg: (err && err.message) || String(err) }); } };`;
function killWorker() { if (worker) worker.terminate(); worker = null; workerKey = ''; if (pending) { pending.rej(abortErr()); pending = null; } }
function call(msg, transfer, onDl) {
  return new Promise((res, rej) => {
    pending = { res, rej };
    worker.onmessage = e => { const d = e.data; if (d.type === 'dl') { onDl && onDl(d.p); return; } pending = null; d.type === 'error' ? rej(new Error(d.msg)) : res(d); };
    worker.onerror = e => { pending = null; rej(new Error(e.message || '模型載入失敗')); };
    worker.postMessage(msg, transfer || []);
  });
}
async function ensureWorker(model, onStatus) {
  await gpuReady;
  const device = gpu ? 'webgpu' : 'wasm';
  const key = model + '|' + device; if (worker && key === workerKey) return;
  killWorker();
  worker = new Worker(URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' })), { type: 'module' });
  const dtype = gpu ? { encoder_model: gpu.f16 ? 'fp16' : 'fp32', decoder_model_merged: 'q4' } : { encoder_model: 'q8', decoder_model_merged: 'q8' };
  const files = {};
  await call({ type: 'load', model, device, dtype }, null, p => {
    if (p.status === 'progress' && p.total) { files[p.file] = [p.loaded, p.total]; let l = 0, t = 0; for (const k in files) { l += files[k][0]; t += files[k][1]; } onStatus('下載模型 ' + (l / 1e6).toFixed(0) + ' / ' + (t / 1e6).toFixed(0) + ' MB'); }
    else if (p.status === 'ready' || p.status === 'done') onStatus('載入模型中…');
  });
  workerKey = key;
}
/* 一小段（30 秒內）整段丟給 Whisper，不讓它自己切塊：自己切塊時接縫的地方常常漏字 */
async function localPiece(pcm, a, b) {
  const audio = pcm.read(a, b);
  const r = await call({ type: 'run', audio }, [audio.buffer]);
  const off = a / SR, segs = [];
  for (const c of r.chunks) { const [s, e] = c.timestamp || [0, null]; segs.push({ start: off + Math.max(0, s || 0), end: e == null ? b / SR : Math.min(b / SR, off + e), text: c.text }); }
  return segs;
}
async function transcribeLocal(pcm, start, cfg, onBlock, onp, signal, onStatus, env, thr) {
  await ensureWorker(cfg.model, onStatus);
  const bl = blocks(pcm, SR * 120, start);
  const stopper = () => killWorker(); signal.addEventListener('abort', stopper, { once: true });
  try {
    for (let k = 0; k < bl.length; k++) {
      const [a, b] = bl[k]; onp(a / pcm.len, k + 1, bl.length);
      const segs = [];
      // 在說話的停頓處切成 25 秒左右的小段
      let p = a;
      while (p < b) {
        let q = p + SR * 25 >= b - SR * 3 ? b : findCut(pcm, p + SR * 25, SR * 8);
        if (q <= p + SR) q = Math.min(b, p + SR * 25);
        if (hasSpeech(env, thr - 12, p / SR, q / SR)) segs.push(...await localPiece(pcm, p, q));
        p = q;
      }
      await onBlock(segs, b);
    }
  } finally { signal.removeEventListener('abort', stopper); }
}

/* ---------- 雲端 API ---------- */
function wav(f32) {
  const n = f32.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, SR, true); v.setUint32(28, SR * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0, o = 44; i < n; i++, o += 2) { const s = Math.max(-1, Math.min(1, f32[i])); v.setInt16(o, s < 0 ? s * 32768 : s * 32767, true); }
  return new Blob([buf], { type: 'audio/wav' });
}
async function apiChunk(blob, cfg, signal, onWait) {
  for (let attempt = 0; ; attempt++) {
    const fd = new FormData();
    fd.append('file', blob, 'audio.wav'); fd.append('model', cfg.apiModel); fd.append('language', 'zh'); fd.append('response_format', 'verbose_json'); fd.append('temperature', '0'); fd.append('prompt', '以下是繁體中文的逐字稿，有標點符號。');
    let r;
    try { r = await fetch(cfg.apiUrl, { method: 'POST', headers: { Authorization: 'Bearer ' + cfg.apiKey }, body: fd, signal }); }
    catch (e) { if (e.name === 'AbortError') throw e; if (attempt < 4) { onWait(10); await sleep(10000, signal); continue; } throw new Error('連不上 API（網路或 CORS 問題）：' + e.message); }
    if (r.ok) { const j = await r.json(); return (j.segments || [{ start: 0, end: j.duration || null, text: j.text || '' }]).filter(s => !(s.no_speech_prob > 0.9)); }
    const body = await r.text().catch(() => '');
    if ((r.status === 429 || r.status >= 500) && attempt < 8) { const ra = parseFloat(r.headers.get('retry-after')) || Math.min(90, 5 * 2 ** attempt); onWait(ra); await sleep(ra * 1000, signal); continue; }
    if (r.status === 401) throw new Error('API 金鑰無效（401）');
    throw new Error('API 錯誤 ' + r.status + '：' + body.slice(0, 200));
  }
}
async function transcribeApi(pcm, start, cfg, onBlock, onp, signal, onStatus) {
  if (!cfg.apiKey) throw new Error('請先到「設定」填入 API 金鑰');
  const bl = blocks(pcm, SR * 600, start);
  for (let k = 0; k < bl.length; k++) {
    const [a, b] = bl[k]; onp(a / pcm.len, k + 1, bl.length);
    const res = await apiChunk(wav(pcm.read(a, b)), cfg, signal, s => onStatus('伺服器忙碌，' + Math.round(s) + ' 秒後重試…'));
    const off = a / SR, segs = [];
    for (const s of res) segs.push({ start: off + (+s.start || 0), end: s.end == null ? b / SR : off + (+s.end), text: s.text });
    await onBlock(segs, b);
  }
}

/**
 * 辨識一個檔案。resumeAt：從第幾秒接續。onBlock(segs, untilSec) 每完成一段呼叫（拿來存進度）。
 * onStatus(text, progress0to1)
 */
export async function transcribe(file, cfg, resumeAt, onBlock, onStatus, signal) {
  const tag = resumeAt > 0 ? '（接續）' : '';
  onStatus('抽取聲音 0%' + tag, 0);
  const pcm = await extract(file, p => onStatus('抽取聲音 ' + Math.round(p * 100) + '%' + tag, p * 0.1), signal);
  const dur = pcm.len / SR, env = pcmEnv(pcm), thr = speechThr(env);
  const start = Math.min(pcm.len, Math.round(resumeAt * SR));
  if (start < pcm.len - SR * 0.5) {
    const run = cfg.engine === 'api' ? transcribeApi : transcribeLocal;
    await run(pcm, start, cfg, (segs, end) => onBlock(segs, end / SR),
      (p, k, n) => onStatus('辨識中 ' + Math.round(p * 100) + '%（第 ' + k + '/' + n + ' 段）' + tag, 0.1 + p * 0.8), signal, s => onStatus(s), env, thr);
  }
  return { dur, pcm, env };
}
/** 只抽一小段聲音（秒）。回傳 { pcm, base }：pcm 第 0 個樣本是 base 秒 */
export async function loadRange(file, t0, t1, signal) {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track || !(await track.canDecode())) throw new Error('讀不到這支影片的聲音');
    const pcm = new Pcm(); let rs = null, base = 0;
    for await (const wb of new AudioBufferSink(track).buffers(Math.max(0, t0 - 0.5), t1 + 0.5)) {
      if (signal && signal.aborted) throw abortErr();
      const buf = wb.buffer; if (!rs) { rs = new Resampler(buf.sampleRate); base = wb.timestamp; }
      const n = buf.length, chs = buf.numberOfChannels, mono = new Float32Array(n);
      for (let c = 0; c < chs; c++) { const d = buf.getChannelData(c); for (let i = 0; i < n; i++) mono[i] += d[i]; }
      if (chs > 1) for (let i = 0; i < n; i++) mono[i] /= chs;
      pcm.push(rs.process(mono));
    }
    return { pcm, base };
  } finally { try { input.dispose && input.dispose(); } catch (e) {} }
}
/** 只抽聲音（給「檢查字幕」補漏字用） */
export async function loadPcm(file, onStatus, signal) {
  const pcm = await extract(file, p => onStatus('抽取聲音 ' + Math.round(p * 100) + '%', p), signal);
  return { pcm, env: pcmEnv(pcm) };
}
/**
 * 重新辨識幾個小範圍（秒）。回傳每個範圍的片段陣列。
 */
export async function redo(pcm, ranges, cfg, onp, signal, onStatus) {
  const out = [];
  if (cfg.engine === 'api') { if (!cfg.apiKey) throw new Error('請先到「設定」填入 API 金鑰'); }
  else await ensureWorker(cfg.model, onStatus);
  const stopper = () => killWorker(); if (cfg.engine !== 'api') signal.addEventListener('abort', stopper, { once: true });
  try {
    for (let k = 0; k < ranges.length; k++) {
      if (signal.aborted) throw abortErr();
      onp(k / ranges.length, k + 1, ranges.length);
      const a = Math.max(0, Math.round(ranges[k][0] * SR)), b = Math.min(pcm.len, Math.round(ranges[k][1] * SR));
      if (b - a < SR * 0.3) { out.push([]); continue; }
      // 太長的範圍在停頓處切成 25 秒以內的小段
      const parts = []; let p = a;
      while (p < b) { let q = p + SR * 28 >= b ? b : findCut(pcm, p + SR * 25, SR * 8); if (q <= p + SR) q = Math.min(b, p + SR * 25); parts.push([p, q]); p = q; }
      const got = [];
      for (const [x, y] of parts) {
        if (signal.aborted) throw abortErr();
        if (cfg.engine === 'api') {
          const res = await apiChunk(wav(pcm.read(x, y)), cfg, signal, s => onStatus('伺服器忙碌，' + Math.round(s) + ' 秒後重試…'));
          got.push(...res.map(s => ({ start: x / SR + (+s.start || 0), end: s.end == null ? y / SR : Math.min(y / SR, x / SR + (+s.end)), text: s.text })));
        } else got.push(...await localPiece(pcm, x, y));
      }
      out.push(got);
    }
  } finally { signal.removeEventListener('abort', stopper); }
  return out;
}
/* 每 0.05 秒的音量（和 analyze.js 同一種刻度：0＝-70 dB，255＝0 dB） */
function pcmEnv(pcm) {
  const W = SR / ENV_RATE, n = Math.ceil(pcm.len / W), out = new Uint8Array(n);
  for (let f = 0; f < n; f++) {
    const x = pcm.read(f * W, (f + 1) * W); let acc = 0; for (let i = 0; i < x.length; i++) acc += x[i] * x[i];
    const rms = x.length ? Math.sqrt(acc / x.length) : 0, db = rms > 0 ? 20 * Math.log10(rms) : -70;
    out[f] = Math.round(Math.max(0, Math.min(1, (db + 70) / 70)) * 255);
  }
  return out;
}
function hasSpeech(env, thr, a, b) {
  if (!env) return true;
  let n = 0; for (let i = Math.floor(a * ENV_RATE); i < Math.min(env.length, Math.ceil(b * ENV_RATE)); i++) if (env[i] >= thr) n++;
  return n >= 4; // 至少 0.2 秒有聲音才送去辨識，整段安靜就跳過（避免 Whisper 亂冒字）
}
export function stopWorker() { killWorker(); }
