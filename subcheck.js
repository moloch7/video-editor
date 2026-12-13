// 字幕檢查：對齊音軌、找出「有聲音卻沒字幕」和「字太少（可能漏字）」的地方
import { ENV_RATE, autoThreshold } from './analyze.js';

const FR = 1 / ENV_RATE;
const cjk = /[㐀-鿿豈-﫿぀-ヿ]/;
/** 估算唸出這段文字要幾個「字」：中文一字一個，英文單字算 1.5 個 */
export function charCount(t) {
  let n = 0;
  for (const c of String(t || '')) if (cjk.test(c)) n++;
  const words = String(t || '').match(/[A-Za-z0-9]+/g) || [];
  return n + words.length * 1.5;
}
/** 說話門檻：比找停頓稍微敏感一點，小聲的話也算 */
export const speechThr = env => autoThreshold(env, 0.65);

const isSp = (env, thr, i) => i >= 0 && i < env.length && env[i] >= thr;

/** 有人說話的段落 [[開始秒, 結束秒]]；停頓短於 mergeGap 秒視為同一段 */
export function speechRuns(env, thr, mergeGap = 0.3, minLen = 0.2) {
  const runs = []; let s = -1, last = -1;
  for (let i = 0; i < env.length; i++) {
    if (env[i] < thr) continue;
    if (s < 0) s = i;
    else if ((i - last) * FR > mergeGap) { runs.push([s * FR, (last + 1) * FR]); s = i; }
    last = i;
  }
  if (s >= 0) runs.push([s * FR, (last + 1) * FR]);
  return runs.filter(r => r[1] - r[0] >= minLen);
}
const speechIn = (env, thr, a, b) => { let n = 0; for (let i = Math.max(0, Math.floor(a * ENV_RATE)); i < Math.min(env.length, Math.ceil(b * ENV_RATE)); i++) if (env[i] >= thr) n++; return n * FR; };

/** 把 Whisper 常見的「一直重複同一句」縮成一次 */
export function dedupeLoops(text) {
  let t = String(text || '');
  for (let k = 0; k < 3; k++) t = t.replace(/(.{2,15})(?:[，、\s]?\1){3,}/g, '$1').replace(/(.)\1{5,}/g, '$1$1$1');
  return t;
}

/**
 * 找問題。items：[{start, end, text, id?}]（素材時間，秒）
 * 回傳 { gaps: [[s,e]], low: [index], silent: [index] }
 */
export function findIssues(items, env, thr, a = 0, b = Infinity) {
  b = Math.min(b, env.length * FR);
  const runs = speechRuns(env, thr, 0.3, 0.25).filter(r => r[1] > a && r[0] < b);
  const cov = items.filter(x => x.text && x.text.trim()).map(x => [x.start - 0.25, x.end + 0.25]).sort((p, q) => p[0] - q[0]);
  // 合併有字幕的時間
  const U = []; for (const c of cov) { if (U.length && c[0] <= U[U.length - 1][1]) U[U.length - 1][1] = Math.max(U[U.length - 1][1], c[1]); else U.push([...c]); }
  const gaps = []; let j = 0;
  for (const [rs, re] of runs) {
    let s = Math.max(rs, a); const e = Math.min(re, b);
    while (j < U.length && U[j][1] <= s) j++;
    let k = j;
    while (s < e) {
      if (k < U.length && U[k][0] <= s) { s = Math.max(s, U[k][1]); k++; continue; }
      const ge = k < U.length ? Math.min(e, U[k][0]) : e;
      if (ge - s >= 0.6 && speechIn(env, thr, s, ge) >= 0.45) {
        const g = gaps[gaps.length - 1];
        if (g && s - g[1] < 0.4) g[1] = ge; else gaps.push([s, ge]);
      }
      s = ge;
    }
  }
  const low = [], silent = [];
  items.forEach((x, i) => {
    if (!x.text || !x.text.trim() || x.end <= a || x.start >= b) return;
    const sp = speechIn(env, thr, x.start, x.end), n = charCount(x.text);
    if (sp >= 1.8 && n < sp * 1.3) low.push(i);           // 說了很久，字卻很少 → 可能漏字
    else if (x.end - x.start >= 0.8 && sp < 0.12) silent.push(i); // 這段幾乎沒聲音卻有字 → 可能時間跑掉或亂冒出來的字
  });
  return { gaps, low, silent };
}

/**
 * 字幕時間對齊聲音：開頭對到開始說話、結尾對到說完；
 * 兩句連在一起的，分界點移到中間最安靜的地方。會直接改 subs 的 start / end。
 */
export function alignSubs(subs, env, thr) {
  if (!env || !subs.length) return subs;
  const runs = speechRuns(env, thr, 0.15, 0.1);
  const runAt = t => { let lo = 0, hi = runs.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1; if (runs[m][1] <= t) lo = m + 1; else if (runs[m][0] > t) hi = m - 1; else return m; } return -1; };
  const nextRun = t => runs.find(r => r[0] >= t);
  const prevRun = t => { for (let i = runs.length - 1; i >= 0; i--) if (runs[i][1] <= t) return runs[i]; return null; };
  // 找最安靜的點；一樣安靜時選離原本位置最近的
  const quietest = (x, y, t0) => { let best = t0, bv = 1e9; for (let i = Math.max(0, Math.floor(x * ENV_RATE)); i <= Math.min(env.length - 1, Math.ceil(y * ENV_RATE)); i++) { const t = (i + 0.5) * FR, v = env[i] + Math.abs(t - t0) * 8; if (v < bv) { bv = v; best = t; } } return env[Math.floor(best * ENV_RATE)] < env[Math.floor(t0 * ENV_RATE)] - 10 ? best : t0; };
  const L = subs.slice().sort((p, q) => p.start - q.start);
  for (let k = 0; k < L.length; k++) {
    const s = L[k], prev = L[k - 1];
    const joined = prev && s.start - prev.end < 0.12;
    if (joined && isSp(env, thr, Math.floor(s.start * ENV_RATE))) {
      // 和上一句連著、而且還在說話中：分界移到附近最安靜的地方
      const lo = Math.max(prev.start + 0.3, s.start - 0.45), hi = Math.min(s.end - 0.3, s.start + 0.45);
      if (hi > lo) { const q = quietest(lo, hi, s.start); prev.end = q; s.start = q; }
    } else {
      const ri = runAt(s.start);
      if (ri < 0) { const r = nextRun(s.start); if (r && r[0] - s.start <= 1.0 && r[0] < s.end - 0.2) s.start = Math.max(r[0] - 0.08, prev ? prev.end : 0); }
      else if (s.start - runs[ri][0] <= 0.8 && (!prev || prev.end <= runs[ri][0] + 0.05)) s.start = Math.max(runs[ri][0] - 0.08, prev ? prev.end : 0);
    }
    const nx = L[k + 1];
    if (nx && nx.start - s.end < 0.12) continue; // 下一句連著，等下一輪處理分界
    const ri = runAt(s.end - 0.001);
    if (ri < 0) { const r = prevRun(s.end); if (r && s.end - r[1] <= 1.2 && r[1] > s.start + 0.2) s.end = r[1] + 0.15; }
    else if (runs[ri][1] - s.end <= (nx && nx.start < runs[ri][1] ? 0 : 1.5)) s.end = runs[ri][1] + 0.15;
    if (nx && s.end > nx.start) s.end = nx.start;
    if (s.end - s.start < 0.3) s.end = Math.min(s.start + 0.3, nx ? Math.max(s.start + 0.05, nx.start) : s.start + 0.3);
  }
  return subs;
}

/** 要重新辨識的範圍：漏字段落加上一點前後空間，太長的切開，太近的合併 */
export function redoRanges(list, maxLen = 25) {
  const r = list.map(([s, e]) => [Math.max(0, s - 0.3), e + 0.3]).sort((p, q) => p[0] - q[0]);
  const m = []; for (const x of r) { const y = m[m.length - 1]; if (y && x[0] - y[1] < 0.5 && x[1] - y[0] <= maxLen) y[1] = Math.max(y[1], x[1]); else m.push(x); }
  const out = []; for (const [s, e] of m) { const n = Math.ceil((e - s) / maxLen); for (let i = 0; i < n; i++) out.push([s + (e - s) * i / n, s + (e - s) * (i + 1) / n]); }
  return out;
}
