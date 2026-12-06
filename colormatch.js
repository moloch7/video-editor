// 參考配色：量參考畫面的「樣子」，再自動找出一組 Q Cut 調色數值，讓你的畫面變得像它
import { gradedPixels, COLOR0 } from './render.js';

// 去掉截圖四周的黑邊（YouTube 播放器、手機截圖常有）
export function trimBorders(img) {
  const { width: w, height: h, data: d } = img;
  const dark = (x, y) => { const i = (y * w + x) * 4; return d[i] + d[i + 1] + d[i + 2] < 45; };
  const rowDark = y => { let n = 0; for (let x = 0; x < w; x++) n += dark(x, y); return n > w * 0.92; };
  const colDark = x => { let n = 0; for (let y = 0; y < h; y++) n += dark(x, y); return n > h * 0.92; };
  let t = 0, b = h - 1, l = 0, r = w - 1;
  while (t < h / 3 && rowDark(t)) t++; while (b > h * 2 / 3 && rowDark(b)) b--;
  while (l < w / 3 && colDark(l)) l++; while (r > w * 2 / 3 && colDark(r)) r--;
  return { x: l, y: t, w: r - l + 1, h: b - t + 1 };
}

export function stats(img) {
  const d = img.data, hist = new Float64Array(256);
  let n = 0, sat = 0, warm = 0, tint = 0, nn = 0, aw = 0, at = 0;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i] / 255, g = d[i + 1] / 255, b = d[i + 2] / 255;
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b, mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    hist[Math.min(255, Math.round(l * 255))]++; n++;
    const s = mx > 0.02 ? (mx - mn) / mx : 0; sat += s;
    aw += r - b; at += g - (r + b) / 2;
    // 色溫、色調只看「接近白／灰」的地方（白桌面、牆），彩色的東西不算，才不會被作品本身的顏色騙
    if (s < 0.28 && l > 0.15 && l < 0.97) { warm += r - b; tint += g - (r + b) / 2; nn++; }
  }
  if (nn > n * 0.04) { warm /= nn; tint /= nn; } else { warm = aw / n * 0.5; tint = at / n * 0.5; }
  const qs = [0.03, 0.15, 0.35, 0.5, 0.65, 0.85, 0.97], q = []; let c = 0, k = 0;
  for (let i = 0; i < 256 && k < qs.length; i++) { c += hist[i]; while (k < qs.length && c >= n * qs[k]) { q.push(i / 255); k++; } }
  while (q.length < qs.length) q.push(1);
  return { q, sat: sat / n, warm, tint };
}

const W8 = [1.5, 1, 1, 1.2, 1, 1, 1.5];
function loss(a, b, c) {
  let e = 0;
  for (let i = 0; i < a.q.length; i++) e += W8[i] * (a.q[i] - b.q[i]) ** 2;
  e += 2.5 * (a.sat - b.sat) ** 2 + 6 * (a.warm - b.warm) ** 2 + 8 * (a.tint - b.tint) ** 2;
  for (const k in c) e += 1e-6 * c[k] * c[k]; // 能小就小，避免調得太誇張
  return e;
}

const PARAMS = [['bright', -50, 50], ['contrast', -50, 50], ['shadows', -60, 60], ['highlights', -60, 60], ['sat', -80, 60], ['temp', -60, 60], ['tint', -40, 40], ['fade', 0, 50]];

// src：你的畫面（影片格或圖片）；ref：參考畫面的 stats
export function match(src, sw, sh, ref) {
  const c = {}; for (const [k] of PARAMS) c[k] = 0;
  const ev = cc => loss(stats(gradedPixels(src, sw, sh, { ...COLOR0, ...cc })), ref, cc);
  let best = ev(c);
  for (const step of [16, 8, 4, 2, 1]) {
    for (let pass = 0; pass < 6; pass++) {
      let improved = false;
      for (const [k, mn, mx] of PARAMS) {
        for (const dir of [1, -1]) {
          const v = Math.max(mn, Math.min(mx, c[k] + dir * step)); if (v === c[k]) continue;
          const t = { ...c, [k]: v }, e = ev(t);
          if (e < best - 1e-7) { best = e; c[k] = v; improved = true; break; }
        }
      }
      if (!improved) break;
    }
  }
  for (const k in c) c[k] = Math.round(c[k]);
  return { ...COLOR0, ...c };
}
