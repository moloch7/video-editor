// 畫面繪製：預覽與匯出共用，確保兩邊看到的一樣
export const FONTS = [
  { id: 'Noto Sans TC', name: '思源黑體（標準）', w: [400, 900] },
  { id: 'Chiron Hei HK', name: '昭源黑體（俐落）', w: [400, 900] },
  { id: 'Chiron GoRound TC', name: '昭源圓體（圓潤）', w: [400, 900] },
  { id: 'Noto Serif TC', name: '思源宋體', w: [500, 900] },
  { id: 'Chiron Sung HK', name: '昭源宋體', w: [400, 900] },
  { id: 'Cactus Classical Serif', name: '仙人掌明體（古典）', w: [400, 400] },
  { id: 'Chocolate Classical Sans', name: '巧克力古典黑體', w: [400, 400] },
  { id: 'LXGW WenKai TC', name: '霞鶩文楷（文青）', w: [400, 700] },
  { id: 'Iansui', name: '芫荽（手寫感）', w: [400, 400] },
  { id: 'Huninn', name: '粉圓體（可愛）', w: [400, 400] },
  { id: 'Bpmf Huninn', name: '粉圓注音（字旁有注音）', w: [400, 400] },
];
export const fontWeight = (id, bold) => { const f = FONTS.find(x => x.id === id) || FONTS[0]; return bold ? f.w[1] : f.w[0]; };
export const fontCss = (id, bold, px) => `${fontWeight(id, bold)} ${Math.round(px)}px "${id}", "Noto Sans TC", sans-serif`;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = p => p * p * (3 - 2 * p);

/** 等字型下載好（Google Fonts 中文字型是分段下載，要指定用到的字） */
export async function ensureFonts(list) {
  await Promise.all(list.map(([css, text]) => document.fonts.load(css, text || '字').catch(() => {})));
}

/* ---------- 調色 ---------- */
export const COLOR0 = { bright: 0, contrast: 0, sat: 0, temp: 0 };
export const COLOR_PRESETS = [
  ['原色', { bright: 0, contrast: 0, sat: 0, temp: 0 }],
  ['明亮', { bright: 12, contrast: 6, sat: 8, temp: 0 }],
  ['暖色', { bright: 4, contrast: 4, sat: 6, temp: 35 }],
  ['冷色', { bright: 2, contrast: 6, sat: -4, temp: -35 }],
  ['鮮豔', { bright: 2, contrast: 12, sat: 35, temp: 0 }],
  ['柔和', { bright: 8, contrast: -18, sat: -12, temp: 10 }],
  ['復古', { bright: 4, contrast: -10, sat: -35, temp: 40 }],
  ['黑白', { bright: 0, contrast: 15, sat: -100, temp: 0 }],
];
export const hasColor = c => !!(c && (c.bright || c.contrast || c.sat || c.temp));
export function colorFilter(c) {
  if (!hasColor(c)) return 'none';
  return `brightness(${1 + c.bright / 100}) contrast(${1 + c.contrast / 100}) saturate(${Math.max(0, 1 + c.sat / 100)})`;
}

/* ---------- 畫面調整：縮放、移動、旋轉、填滿方式 ---------- */
export const FITS = [['contain', '完整顯示（上下或左右留黑邊）'], ['cover', '填滿畫面（裁掉超出的部分）'], ['blur', '模糊背景填滿（直橫互轉推薦）']];
export const KENBURNS = [['none', '不動'], ['in', '慢慢放大'], ['out', '慢慢縮小'], ['left', '往左移'], ['right', '往右移']];
let blurC = null;
/**
 * 畫一個畫面來源（影片格、圖片），套用調色與畫面調整。
 * it：片段設定（color、tf、kb、type）；tl：片段內第幾秒；dur：片段長度
 */
export function drawVisual(ctx, src, sw, sh, W, H, it, tl, dur) {
  if (!src || !sw || !sh) return;
  const tf = it.tf || {}, rot = (((tf.rot || 0) % 360) + 360) % 360, swap = rot === 90 || rot === 270;
  const iw = swap ? sh : sw, ih = swap ? sw : sh, fit = tf.fit || (it.type === 'image' ? 'cover' : 'contain');
  const base = fit === 'cover' ? Math.max(W / iw, H / ih) : Math.min(W / iw, H / ih);
  let z = tf.zoom || 1, px = tf.x || 0, py = tf.y || 0;
  const kb = it.kb || 'none';
  if (kb !== 'none' && dur > 0) {
    const e = clamp(tl / dur, 0, 1);
    if (kb === 'in') z *= 1 + 0.18 * e; else if (kb === 'out') z *= 1.18 - 0.18 * e;
    else if (kb === 'left') { z *= 1.15; px += 0.1 - 0.2 * e; } else if (kb === 'right') { z *= 1.15; px += -0.1 + 0.2 * e; }
  }
  const filt = colorFilter(it.color);
  if (fit === 'blur') {
    // 模糊背景：先縮成很小再放大，便宜又好看
    const bw = 48, bh = Math.max(8, Math.round(48 * H / W));
    if (!blurC) blurC = document.createElement('canvas');
    if (blurC.width !== bw || blurC.height !== bh) { blurC.width = bw; blurC.height = bh; }
    const bx = blurC.getContext('2d'), cs = Math.max(bw / iw, bh / ih);
    bx.save(); bx.clearRect(0, 0, bw, bh); bx.translate(bw / 2, bh / 2); bx.rotate(rot * Math.PI / 180); bx.drawImage(src, -sw * cs / 2, -sh * cs / 2, sw * cs, sh * cs); bx.restore();
    ctx.save(); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.filter = (filt !== 'none' ? filt + ' ' : '') + 'brightness(0.6)';
    ctx.drawImage(blurC, -W * 0.05, -H * 0.05, W * 1.1, H * 1.1); ctx.restore();
  }
  const k = base * z;
  ctx.save();
  ctx.translate(W / 2 + px * W / 2, H / 2 + py * H / 2);
  ctx.rotate(rot * Math.PI / 180);
  if (tf.flip) ctx.scale(-1, 1);
  if (filt !== 'none') ctx.filter = filt;
  ctx.drawImage(src, -sw * k / 2, -sh * k / 2, sw * k, sh * k);
  ctx.filter = 'none';
  const c = it.color;
  if (c && c.temp) {
    ctx.globalCompositeOperation = 'soft-light'; ctx.globalAlpha = Math.min(1, Math.abs(c.temp) / 100) * 0.7;
    ctx.fillStyle = c.temp > 0 ? '#ff8a1e' : '#2a7dff'; ctx.fillRect(-sw * k / 2, -sh * k / 2, sw * k, sh * k);
  }
  ctx.restore();
}
export function drawFit(ctx, src, sw, sh, W, H) {
  if (!sw || !sh) return;
  const s = Math.min(W / sw, H / sh), dw = sw * s, dh = sh * s;
  ctx.drawImage(src, (W - dw) / 2, (H - dh) / 2, dw, dh);
}

/* ---------- 轉場 ---------- */
export const TRANSITIONS = [['none', '無'], ['dissolve', '交叉溶接'], ['black', '黑場淡入淡出'], ['white', '閃白'], ['push', '推移'], ['wipe', '擦除'], ['zoom', '放大進場'], ['slideup', '往上推']];
/** A：前一個畫面，B：下一個畫面，p：0→1 */
export function compose(ctx, A, B, p, type, W, H) {
  const e = ease(clamp(p, 0, 1));
  switch (type) {
    case 'black': case 'white': {
      ctx.drawImage(p < 0.5 ? A : B, 0, 0, W, H);
      ctx.globalAlpha = p < 0.5 ? p * 2 : (1 - p) * 2; ctx.fillStyle = type === 'black' ? '#000' : '#fff'; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1; break;
    }
    case 'push': ctx.drawImage(A, -e * W, 0, W, H); ctx.drawImage(B, (1 - e) * W, 0, W, H); break;
    case 'slideup': ctx.drawImage(A, 0, -e * H, W, H); ctx.drawImage(B, 0, (1 - e) * H, W, H); break;
    case 'wipe': ctx.drawImage(A, 0, 0, W, H); ctx.save(); ctx.beginPath(); ctx.rect(0, 0, e * W, H); ctx.clip(); ctx.drawImage(B, 0, 0, W, H); ctx.restore(); break;
    case 'zoom': { ctx.drawImage(A, 0, 0, W, H); const s = 0.7 + 0.3 * e; ctx.globalAlpha = Math.min(1, p * 1.6); ctx.drawImage(B, W * (1 - s) / 2, H * (1 - s) / 2, W * s, H * s); ctx.globalAlpha = 1; break; }
    default: ctx.drawImage(A, 0, 0, W, H); ctx.globalAlpha = e; ctx.drawImage(B, 0, 0, W, H); ctx.globalAlpha = 1;
  }
}

/* ---------- 文字 ---------- */
function wrapLines(ctx, text, maxW) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let cur = '';
    for (const ch of [...para]) { if (cur && ctx.measureText(cur + ch).width > maxW) { out.push(cur); cur = ch; } else cur += ch; }
    out.push(cur);
  }
  return out;
}
function roundRect(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h); }

export function drawTitle(ctx, it, W, H) {
  ctx.fillStyle = it.bg || '#000';
  ctx.fillRect(0, 0, W, H);
  const base = Math.min(W, H), px = base * (it.size || 9) / 100;
  ctx.font = fontCss(it.font, it.bold !== false, px);
  ctx.fillStyle = it.color || '#fff';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const lines = wrapLines(ctx, it.text || '', W * 0.86), lh = px * 1.35;
  const y0 = H / 2 - (lines.length - 1) * lh / 2;
  lines.forEach((l, i) => ctx.fillText(l, W / 2, y0 + i * lh));
}

/* 字幕樣式 */
const SP = o => ({ font: 'Noto Sans TC', bold: true, color: '#ffffff', outline: '#000000', outW: 18, box: 'none', boxColor: '#ffe14d', shadow: false, glow: '', ...o });
export const SUB_PRESETS = [
  ['經典白字', SP({})],
  ['黃字黑邊', SP({ color: '#ffe14d' })],
  ['粗黑大字', SP({ font: 'Chiron Hei HK', outW: 30 })],
  ['電影感', SP({ bold: false, outW: 0, shadow: true })],
  ['黑底白字', SP({ bold: false, outW: 0, box: 'dark' })],
  ['白底黑字', SP({ color: '#1b1b1b', outW: 0, box: 'light' })],
  ['黃底黑字', SP({ color: '#1b1b1b', outW: 0, box: 'color', boxColor: '#ffe14d' })],
  ['粉彩底框', SP({ font: 'Huninn', color: '#4a2c2a', outW: 0, box: 'color', boxColor: '#f9d5d3' })],
  ['綜藝粗框', SP({ font: 'Huninn', outline: '#e8590c', outW: 30 })],
  ['圓體可愛', SP({ font: 'Chiron GoRound TC', outline: '#e05a8a', outW: 24 })],
  ['霓虹發光', SP({ font: 'Chiron GoRound TC', outW: 0, glow: '#36e0ff' })],
  ['文青手寫', SP({ font: 'LXGW WenKai TC', bold: false, color: '#fffaf0', outW: 0, shadow: true })],
  ['手寫溫暖', SP({ font: 'Iansui', color: '#fff4e0', outline: '#5a3a1a', outW: 14 })],
  ['古典明體', SP({ font: 'Cactus Classical Serif', bold: false, color: '#f5ecd7', outline: '#2b2117', outW: 10, shadow: true })],
  ['注音字幕', SP({ font: 'Bpmf Huninn', outW: 16 })],
];
export function drawSubtitle(ctx, text, W, H, st) {
  if (!text) return;
  const base = Math.min(W, H), px = base * (st.size || 5.5) / 100;
  ctx.font = fontCss(st.font || 'Noto Sans TC', st.bold !== false, px);
  ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  ctx.lineJoin = 'round'; ctx.miterLimit = 2;
  const lines = wrapLines(ctx, text, W * 0.9), lh = px * 1.3;
  const bottom = H - H * (st.pos ?? 7) / 100;
  const box = st.box || 'none', outW = st.outW ?? 18;
  if (box !== 'none') {
    ctx.fillStyle = box === 'light' ? 'rgba(255,255,255,.92)' : box === 'color' ? (st.boxColor || '#ffe14d') : 'rgba(0,0,0,.62)';
    lines.forEach((l, i) => {
      const y = bottom - (lines.length - 1 - i) * lh, w = ctx.measureText(l).width;
      roundRect(ctx, W / 2 - w / 2 - px * 0.35, y - px * 1.0, w + px * 0.7, px * 1.3, px * 0.2); ctx.fill();
    });
  }
  ctx.fillStyle = st.color || '#fff'; ctx.strokeStyle = st.outline || '#000'; ctx.lineWidth = px * outW / 100;
  if (st.shadow) { ctx.shadowColor = 'rgba(0,0,0,.75)'; ctx.shadowBlur = px * 0.25; ctx.shadowOffsetY = px * 0.06; }
  lines.forEach((l, i) => {
    const y = bottom - (lines.length - 1 - i) * lh;
    if (st.glow) { ctx.save(); ctx.shadowColor = st.glow; ctx.shadowBlur = px * 0.6; ctx.shadowOffsetY = 0; ctx.fillStyle = st.glow; ctx.fillText(l, W / 2, y); ctx.shadowBlur = px * 0.25; ctx.fillText(l, W / 2, y); ctx.restore(); }
    if (outW > 0) ctx.strokeText(l, W / 2, y);
    ctx.fillText(l, W / 2, y);
  });
  ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
}

/* 文字疊加（浮在影片上的標題、名牌、說明） */
export const OV_STYLES = [
  ['plain', '白字黑邊'], ['box', '色塊底'], ['lower', '名牌（左下）'], ['big', '大標題'], ['shadow', '柔和陰影'],
];
export const OV_ANIMS = [['fade', '淡入淡出'], ['pop', '彈出'], ['slideup', '由下滑入'], ['type', '打字機'], ['none', '無']];
/** 回傳文字的外框 {x,y,w,h}，給預覽拖曳用 */
export function drawOverlay(ctx, ov, W, H, tl) {
  const dur = ov.dur || 3, base = Math.min(W, H), px = base * (ov.size || 6) / 100;
  const style = ov.style || 'plain', anim = ov.anim || 'fade';
  let text = ov.text || '';
  let alpha = 1, scale = 1, dy = 0;
  const inT = Math.min(0.45, dur / 3), outT = Math.min(0.35, dur / 4);
  if (anim === 'fade') alpha = clamp(Math.min(tl / inT, (dur - tl) / outT), 0, 1);
  else if (anim === 'pop') { const q = clamp(tl / 0.35, 0, 1); scale = q < 1 ? 1 + 2.2 * Math.pow(q - 1, 3) + 1.2 * Math.pow(q - 1, 2) : 1; scale = Math.max(0.01, scale); alpha = clamp((dur - tl) / outT, 0, 1) * clamp(q * 3, 0, 1); }
  else if (anim === 'slideup') { const q = ease(clamp(tl / inT, 0, 1)); dy = (1 - q) * px * 1.2; alpha = Math.min(q, clamp((dur - tl) / outT, 0, 1)); }
  else if (anim === 'type') { const chars = [...text]; const n = Math.floor(clamp(tl / Math.max(0.4, Math.min(dur * 0.6, chars.length * 0.07)), 0, 1) * chars.length); text = chars.slice(0, n).join(''); alpha = clamp((dur - tl) / outT, 0, 1); }
  const big = style === 'big';
  ctx.save();
  ctx.font = fontCss(ov.font || 'Noto Sans TC', ov.bold !== false, big ? px * 1.4 : px);
  const fpx = big ? px * 1.4 : px, lh = fpx * 1.3;
  const full = wrapLines(ctx, ov.text || '', W * 0.88);
  const lines = anim === 'type' ? wrapLines(ctx, text, W * 0.88) : full;
  const tw = Math.max(1, ...full.map(l => ctx.measureText(l).width)), th = full.length * lh;
  const left = style === 'lower';
  const cx = ov.x * W, cy = ov.y * H + dy;
  const x0 = left ? cx : cx - tw / 2, y0 = cy - th / 2;
  ctx.globalAlpha = alpha;
  ctx.translate(left ? x0 : cx, cy); ctx.scale(scale, scale); ctx.translate(left ? -x0 : -cx, -cy);
  const pad = fpx * 0.4, accent = ov.accent || '#f0a64a';
  if (style === 'box') { ctx.fillStyle = ov.bg || 'rgba(0,0,0,.65)'; roundRect(ctx, x0 - pad, y0 - pad * 0.6, tw + pad * 2, th + pad * 1.2, fpx * 0.25); ctx.fill(); }
  if (style === 'lower') {
    ctx.fillStyle = ov.bg || 'rgba(20,18,15,.82)'; roundRect(ctx, x0 - pad * 0.4, y0 - pad * 0.6, tw + pad * 2.2, th + pad * 1.2, fpx * 0.12); ctx.fill();
    ctx.fillStyle = accent; ctx.fillRect(x0 - pad * 0.4, y0 - pad * 0.6, fpx * 0.18, th + pad * 1.2);
  }
  ctx.textAlign = left ? 'left' : 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  const tx = left ? x0 + pad * 0.6 : cx;
  if (style === 'shadow') { ctx.shadowColor = 'rgba(0,0,0,.8)'; ctx.shadowBlur = fpx * 0.35; ctx.shadowOffsetY = fpx * 0.08; }
  ctx.fillStyle = ov.color || '#fff'; ctx.strokeStyle = ov.outline || '#000'; ctx.lineWidth = fpx * 0.16;
  lines.forEach((l, i) => {
    const y = y0 + lh * (i + 0.5);
    if (style === 'plain' || style === 'big') ctx.strokeText(l, tx, y);
    ctx.fillText(l, tx, y);
  });
  ctx.restore();
  return { x: x0 - pad, y: y0 - pad, w: tw + pad * 2 + (left ? pad * 1.2 : 0), h: th + pad * 2 };
}

/* Logo 浮水印 */
export const LOGO_POS = [['tl', '左上'], ['tr', '右上'], ['bl', '左下'], ['br', '右下']];
export function drawLogo(ctx, img, lg, W, H) {
  if (!img || !lg) return;
  const w = W * (lg.size || 12) / 100, h = w * (img.height / img.width), m = Math.min(W, H) * 0.035;
  const pos = lg.pos || 'tr', x = pos[1] === 'l' ? m : W - m - w, y = pos[0] === 't' ? m : H - m - h;
  ctx.save(); ctx.globalAlpha = lg.opacity ?? 0.85; ctx.drawImage(img, x, y, w, h); ctx.restore();
}
