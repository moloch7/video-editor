// 聲音分析：每 0.05 秒算一次音量，拿來畫波形、找停頓、背景音樂自動降低音量
import { Input, ALL_FORMATS, BlobSource, AudioBufferSink } from './vendor/mediabunny.min.mjs';

export const ENV_RATE = 20; // 每秒 20 個點
const DB_MIN = -70;

/** 回傳 Uint8Array：0 = 安靜（-70 dB 以下），255 = 最大聲（0 dB） */
export async function analyzeAudio(file, onp, signal) {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track || !(await track.canDecode())) return null;
    let dur = 0; try { dur = await input.computeDuration(); } catch (e) {}
    const out = new Uint8Array(Math.ceil((dur || 1) * ENV_RATE) + 2);
    let win = 0, acc = 0, cnt = 0, idx = 0, sr = 0, last = 0;
    const flush = () => {
      const rms = cnt ? Math.sqrt(acc / cnt) : 0, db = rms > 0 ? 20 * Math.log10(rms) : DB_MIN;
      if (idx < out.length) out[idx] = Math.round(Math.max(0, Math.min(1, (db - DB_MIN) / -DB_MIN)) * 255);
      idx++; acc = 0; cnt = 0;
    };
    for await (const wb of new AudioBufferSink(track).buffers()) {
      if (signal && signal.aborted) throw new DOMException('已停止', 'AbortError');
      const b = wb.buffer; if (!sr) { sr = b.sampleRate; win = Math.round(sr / ENV_RATE); }
      const target = Math.floor(wb.timestamp * ENV_RATE);
      while (idx < target) flush(); // 中間沒有聲音資料的地方
      const chs = b.numberOfChannels, n = b.length, c0 = b.getChannelData(0), c1 = chs > 1 ? b.getChannelData(1) : null;
      for (let i = 0; i < n; i++) {
        const v = c1 ? (c0[i] + c1[i]) * 0.5 : c0[i];
        acc += v * v; cnt++;
        if (cnt >= win) flush();
      }
      if (dur && wb.timestamp - last > 2) { last = wb.timestamp; onp && onp(Math.min(1, wb.timestamp / dur)); }
    }
    if (cnt) flush();
    return out.subarray(0, Math.max(1, Math.min(out.length, idx)));
  } finally { try { input.dispose && input.dispose(); } catch (e) {} }
}

export const toB64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
export const fromB64 = b => { const s = atob(b), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
export const levelToDb = v => DB_MIN + (v / 255) * -DB_MIN;
export const dbToLevel = db => Math.round(Math.max(0, Math.min(1, (db - DB_MIN) / -DB_MIN)) * 255);

/** 自動算出「有人在說話」的門檻：介於背景噪音和說話音量之間 */
export function autoThreshold(env, sensitivity = 0.5) {
  const arr = Array.from(env).sort((a, b) => a - b);
  const q = p => arr[Math.min(arr.length - 1, Math.floor(arr.length * p))];
  const floor = q(0.1), loud = q(0.9);
  if (loud - floor < 10) return floor + 6;
  return floor + (loud - floor) * (0.15 + 0.35 * (1 - sensitivity));
}

/**
 * 在 [a, b)（秒）裡找出要保留的說話段落。
 * minGap：至少安靜幾秒才算停頓；pad：每段前後多留幾秒
 */
export function speechRanges(env, a, b, thr, minGap, pad) {
  const i0 = Math.max(0, Math.floor(a * ENV_RATE)), i1 = Math.min(env.length, Math.ceil(b * ENV_RATE));
  const keep = [];
  let start = -1, lastLoud = -1;
  for (let i = i0; i < i1; i++) {
    if (env[i] >= thr) {
      if (start < 0) start = i;
      else if ((i - lastLoud) / ENV_RATE >= minGap) { keep.push([start, lastLoud + 1]); start = i; }
      lastLoud = i;
    }
  }
  if (start >= 0) keep.push([start, lastLoud + 1]);
  const out = [];
  for (const [s, e] of keep) {
    const x = Math.max(a, s / ENV_RATE - pad), y = Math.min(b, e / ENV_RATE + pad);
    if (out.length && x <= out[out.length - 1][1] + 0.05) out[out.length - 1][1] = y; else if (y - x > 0.15) out.push([x, y]);
  }
  return out;
}

/** 波形圖（給時間軸用） */
export function waveformImage(env, maxW = 4000) {
  const w = Math.max(1, Math.min(maxW, env.length)), h = 40, c = document.createElement('canvas');
  c.width = w; c.height = h; const g = c.getContext('2d');
  g.fillStyle = 'rgba(0,0,0,.5)'; g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgba(255,236,200,.9)';
  const per = env.length / w;
  for (let x = 0; x < w; x++) {
    let m = 0; const s = Math.floor(x * per), e = Math.max(s + 1, Math.floor((x + 1) * per));
    for (let i = s; i < e; i++) if (env[i] > m) m = env[i];
    const v = Math.max(0, (m - 60) / 195), hh = Math.max(1, v * h);
    g.fillRect(x, h - hh, 1, hh);
  }
  return c.toDataURL('image/png');
}
