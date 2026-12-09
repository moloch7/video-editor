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
export const COLOR0 = { expo: 0, bright: 0, contrast: 0, mid: 0, shadows: 0, highlights: 0, whites: 0, blacks: 0, sat: 0, vib: 0, temp: 0, tint: 0, hue: 0, fade: 0, sharp: 0, vignette: 0 };
const C = o => ({ ...COLOR0, ...o });
export const COLOR_PRESETS = [
  ['原色', C({}), '常用'],
  ['明亮暖白', C({ bright: 12, contrast: -8, shadows: 20, highlights: -10, sat: -10, vib: 5, temp: 12, tint: 3, fade: 8 }), '常用'],
  ['明亮', C({ bright: 10, contrast: 6, shadows: 15, vib: 15 }), '常用'],
  ['柔和', C({ bright: 6, contrast: -18, highlights: -20, sat: -10, temp: 8 }), '常用'],
  ['鮮豔', C({ contrast: 12, sat: 20, vib: 30, sharp: 20 }), '常用'],
  ['日系', C({ bright: 12, contrast: -12, shadows: 30, sat: -18, temp: -8, tint: 6, fade: 25 }), '清新'],
  ['清新', C({ bright: 10, contrast: -4, shadows: 18, sat: -6, vib: 18, temp: -10, tint: -4 }), '清新'],
  ['奶油白', C({ bright: 14, contrast: -12, shadows: 22, highlights: -15, sat: -18, temp: 18, tint: 4, fade: 12 }), '清新'],
  ['粉嫩', C({ bright: 10, contrast: -10, shadows: 15, sat: -5, vib: 10, temp: 8, tint: 18, fade: 10 }), '清新'],
  ['薄荷', C({ bright: 8, contrast: -6, shadows: 12, sat: -10, temp: -18, tint: -15, fade: 10 }), '清新'],
  ['透亮', C({ bright: 8, contrast: 10, shadows: 25, highlights: -20, vib: 20, sharp: 15 }), '清新'],
  ['暖色', C({ bright: 4, contrast: 4, sat: 6, temp: 35 }), '溫暖'],
  ['手作暖光', C({ bright: 6, contrast: 6, shadows: 10, highlights: -12, sat: 4, vib: 10, temp: 25, sharp: 10, vignette: 12 }), '溫暖'],
  ['奶茶', C({ bright: 6, contrast: -8, sat: -28, temp: 28, tint: 6, fade: 18 }), '溫暖'],
  ['秋天', C({ contrast: 10, sat: 10, vib: 15, temp: 30, tint: 6, hue: -6, vignette: 15 }), '溫暖'],
  ['美食', C({ bright: 6, contrast: 10, sat: 12, vib: 25, temp: 18, sharp: 25 }), '溫暖'],
  ['人像', C({ bright: 6, contrast: -6, shadows: 15, highlights: -10, vib: 10, temp: 8, sharp: -10 }), '溫暖'],
  ['冷色', C({ bright: 2, contrast: 6, sat: -4, temp: -35 }), '冷調'],
  ['冷白', C({ bright: 10, contrast: 4, shadows: 12, sat: -15, temp: -25, tint: 2 }), '冷調'],
  ['藍調時刻', C({ bright: -4, contrast: 10, shadows: -6, sat: -5, temp: -40, tint: 8, vignette: 25 }), '冷調'],
  ['莫蘭迪', C({ bright: 4, contrast: -15, sat: -40, temp: 6, tint: 4, fade: 20 }), '冷調'],
  ['高級灰', C({ contrast: 8, highlights: -12, sat: -45, vib: -10, temp: -4, fade: 10 }), '冷調'],
  ['電影感', C({ contrast: 18, shadows: -10, highlights: -25, sat: -12, temp: 10, tint: -6, vignette: 35 }), '電影'],
  ['青橙', C({ contrast: 15, shadows: -8, sat: 8, vib: 15, temp: 15, tint: -12, hue: -4, vignette: 20 }), '電影'],
  ['底片', C({ contrast: 8, shadows: 10, sat: -8, temp: 12, tint: 8, fade: 30, vignette: 20 }), '電影'],
  ['膠片綠', C({ contrast: 6, shadows: 8, sat: -12, temp: -6, tint: -20, fade: 28, vignette: 18 }), '電影'],
  ['復古', C({ bright: 4, contrast: -10, sat: -35, temp: 40, fade: 35, vignette: 25 }), '電影'],
  ['夜景', C({ bright: -6, contrast: 20, shadows: -15, highlights: 10, vib: 20, temp: -15, sharp: 15, vignette: 30 }), '電影'],
  ['黑白', C({ contrast: 15, sat: -100 }), '黑白'],
  ['柔和黑白', C({ bright: 6, contrast: -15, shadows: 15, sat: -100, fade: 20 }), '黑白'],
  ['高反差黑白', C({ contrast: 40, shadows: -20, highlights: 15, sat: -100, sharp: 30, vignette: 30 }), '黑白'],
  ['棕褐色', C({ contrast: 6, sat: -70, temp: 55, tint: 6, fade: 15, vignette: 20 }), '黑白'],
];
export const COLOR_GROUPS = ['常用', '清新', '溫暖', '冷調', '電影', '黑白'];
export const COLOR_SLIDERS = [
  ['光線', [['expo', '曝光（整體亮暗）', -100, 100], ['bright', '亮度', -60, 60], ['contrast', '對比', -60, 60], ['mid', '中間調（灰階亮暗）', -100, 100], ['highlights', '亮部', -100, 100], ['shadows', '陰影（暗部）', -100, 100], ['whites', '白色（最亮處）', -100, 100], ['blacks', '黑色（最暗處）', -100, 100]]],
  ['顏色', [['sat', '飽和度', -100, 100], ['vib', '自然飽和度', -100, 100], ['temp', '色溫（冷 ↔ 暖）', -100, 100], ['tint', '色調（綠 ↔ 洋紅）', -100, 100], ['hue', '色相', -180, 180]]],
  ['效果', [['fade', '褪色（底片感）', 0, 100], ['sharp', '銳利度', -100, 100], ['vignette', '暗角', 0, 100]]],
];
export const hasColor = c => !!(c && Object.keys(COLOR0).some(k => c[k]));
export function colorFilter(c) {
  if (!hasColor(c)) return 'none';
  return `brightness(${(1 + (c.bright || 0) / 100) * Math.pow(2, (c.expo || 0) / 100 * 1.5)}) contrast(${1 + (c.contrast || 0) / 100}) saturate(${Math.max(0, 1 + (c.sat || 0) / 100)})${c.hue ? ` hue-rotate(${c.hue}deg)` : ''}`;
}
/* 用顯示卡（WebGL）調色：陰影、亮部、色調…一般畫布做不到的都在這裡 */
let GL = null;
const VS = 'attribute vec2 p;varying vec2 v;void main(){v=vec2((p.x+1.)*.5,(1.-p.y)*.5);gl_Position=vec4(p,0.,1.);}';
const FS = `precision mediump float;varying vec2 v;uniform sampler2D t;uniform vec2 px;
uniform float br,co,sh,hl,sa,vi,te,ti,hu,fa,sp,ex,mi,wt,bk;
void main(){
  vec3 c=texture2D(t,v).rgb;
  if(sp!=0.){vec3 b=(texture2D(t,v+vec2(px.x,0.)).rgb+texture2D(t,v-vec2(px.x,0.)).rgb+texture2D(t,v+vec2(0.,px.y)).rgb+texture2D(t,v-vec2(0.,px.y)).rgb)*.25;c=c+(c-b)*sp;}
  c*=exp2(ex*1.5);
  c*=1.+br;
  c*=vec3(1.+te*.12,1.-ti*.08,1.-te*.12);
  float l=dot(c,vec3(.2126,.7152,.0722));
  float ws=1.-smoothstep(0.,.55,l),wh=smoothstep(.45,1.,l);
  c+=c*sh*ws*.9+sh*ws*.06;
  c+=hl*wh*.35;
  if(mi!=0.){c=pow(max(c,vec3(0.)),vec3(pow(2.,-mi*.8)));}
  if(wt!=0.||bk!=0.){float l2=dot(c,vec3(.2126,.7152,.0722));c+=wt*.28*smoothstep(.6,1.,l2)+bk*.14*(1.-smoothstep(0.,.35,l2));}
  c=(c-.5)*(1.+co)+.5;
  l=dot(c,vec3(.2126,.7152,.0722));
  c=mix(vec3(l),c,1.+sa);
  float mx=max(c.r,max(c.g,c.b)),mn=min(c.r,min(c.g,c.b));
  c=mix(vec3(l),c,1.+vi*(1.-clamp(mx-mn,0.,1.)));
  if(hu!=0.){float cs=cos(hu),sn=sin(hu);vec3 k=vec3(.57735);c=c*cs+cross(k,c)*sn+k*dot(k,c)*(1.-cs);}
  c=c*(1.-fa*.22)+fa*.1;
  gl_FragColor=vec4(clamp(c,0.,1.),1.);
}`;
function grader() {
  if (GL !== null) return GL;
  try {
    const cv = document.createElement('canvas'), gl = cv.getContext('webgl', { premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false });
    if (!gl) return (GL = false);
    const sh = (type, src) => { const x = gl.createShader(type); gl.shaderSource(x, src); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; };
    const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error('link');
    gl.useProgram(pr);
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(pr, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const u = {}; for (const k of ['px', 'br', 'co', 'sh', 'hl', 'sa', 'vi', 'te', 'ti', 'hu', 'fa', 'sp', 'ex', 'mi', 'wt', 'bk']) u[k] = gl.getUniformLocation(pr, k);
    return (GL = { cv, gl, u });
  } catch (e) { console.warn('WebGL 調色無法使用，改用簡易調色', e); return (GL = false); }
}
/** 回傳調好色的畫布（尺寸最多 maxW×maxH），不能用時回傳 null */
function gradeSource(src, sw, sh, c, maxW, maxH) {
  const g = grader(); if (!g) return null;
  const s = Math.min(1, maxW / sw, maxH / sh), w = Math.max(2, Math.round(sw * s)), h = Math.max(2, Math.round(sh * s));
  const { gl, cv, u } = g;
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  gl.viewport(0, 0, w, h);
  try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src); } catch (e) { return null; }
  const f = k => (c[k] || 0) / 100;
  gl.uniform2f(u.px, 1 / w, 1 / h);
  gl.uniform1f(u.br, f('bright')); gl.uniform1f(u.co, f('contrast')); gl.uniform1f(u.sh, f('shadows')); gl.uniform1f(u.hl, f('highlights'));
  gl.uniform1f(u.sa, f('sat')); gl.uniform1f(u.vi, f('vib')); gl.uniform1f(u.te, f('temp')); gl.uniform1f(u.ti, f('tint'));
  gl.uniform1f(u.ex, f('expo')); gl.uniform1f(u.mi, f('mid')); gl.uniform1f(u.wt, f('whites')); gl.uniform1f(u.bk, f('blacks'));
  gl.uniform1f(u.hu, (c.hue || 0) * Math.PI / 180); gl.uniform1f(u.fa, f('fade')); gl.uniform1f(u.sp, f('sharp') * 1.5);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  return cv;
}
/* 參考配色用：把畫面縮小、套上調色後讀出像素（WebGL 不能用時就不調色） */
let pixC = null;
export function gradedPixels(src, sw, sh, c, maxW = 128, maxH = 72) {
  const s = Math.min(1, maxW / sw, maxH / sh), w = Math.max(2, Math.round(sw * s)), h = Math.max(2, Math.round(sh * s));
  if (!pixC) pixC = document.createElement('canvas');
  if (pixC.width !== w || pixC.height !== h) { pixC.width = w; pixC.height = h; }
  const g = pixC.getContext('2d', { willReadFrequently: true });
  const out = c && hasColor(c) ? gradeSource(src, sw, sh, c, maxW, maxH) : null;
  g.clearRect(0, 0, w, h); g.drawImage(out || src, 0, 0, w, h);
  return g.getImageData(0, 0, w, h);
}
export const canGrade = () => !!grader();
function vignette(ctx, W, H, amt) {
  if (!amt) return;
  const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.hypot(W, H) / 2);
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, `rgba(0,0,0,${Math.min(0.85, amt / 100 * 0.85)})`);
  ctx.save(); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H); ctx.restore();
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
  const k = base * z, c = it.color;
  const graded = hasColor(c) ? gradeSource(src, sw, sh, c, Math.max(2, sw * k), Math.max(2, sh * k)) : null;
  ctx.save();
  ctx.translate(W / 2 + px * W / 2, H / 2 + py * H / 2);
  ctx.rotate(rot * Math.PI / 180);
  if (tf.flip) ctx.scale(-1, 1);
  if (graded) ctx.drawImage(graded, -sw * k / 2, -sh * k / 2, sw * k, sh * k);
  else {
    if (filt !== 'none') ctx.filter = filt;
    ctx.drawImage(src, -sw * k / 2, -sh * k / 2, sw * k, sh * k);
    ctx.filter = 'none';
    if (c && c.temp) {
      ctx.globalCompositeOperation = 'soft-light'; ctx.globalAlpha = Math.min(1, Math.abs(c.temp) / 100) * 0.7;
      ctx.fillStyle = c.temp > 0 ? '#ff8a1e' : '#2a7dff'; ctx.fillRect(-sw * k / 2, -sh * k / 2, sw * k, sh * k);
    }
  }
  ctx.restore();
  if (c && c.vignette) vignette(ctx, W, H, c.vignette);
}
export function drawFit(ctx, src, sw, sh, W, H) {
  if (!sw || !sh) return;
  const s = Math.min(W / sw, H / sh), dw = sw * s, dh = sh * s;
  ctx.drawImage(src, (W - dw) / 2, (H - dh) / 2, dw, dh);
}

/* ---------- 轉場 ---------- */
export const TRANSITIONS = [
  ['none', '無'], ['dissolve', '交叉溶接'], ['black', '黑場淡入淡出'], ['white', '閃白'], ['blur', '模糊溶接'],
  ['push', '往左推'], ['pushright', '往右推'], ['slideup', '往上推'], ['pushdown', '往下推'],
  ['coverleft', '從右滑入'], ['coverright', '從左滑入'],
  ['wipe', '往右擦除'], ['wipeleft', '往左擦除'], ['wipeup', '往上擦除'], ['wipedown', '往下擦除'],
  ['zoom', '放大進場'], ['zoomout', '縮小退場'], ['zoomblur', '衝刺放大'], ['spin', '旋轉進場'],
  ['circle', '圓形展開'], ['circleclose', '圓形收合'], ['diamond', '菱形展開'], ['clock', '時鐘掃描'],
  ['barn', '左右打開'], ['barnv', '上下打開'], ['blinds', '百葉窗'], ['checker', '方格'],
];
/** A：前一個畫面，B：下一個畫面，p：0→1 */
export function compose(ctx, A, B, p, type, W, H) {
  p = clamp(p, 0, 1);
  const e = ease(p), cx = W / 2, cy = H / 2, hyp = Math.hypot(W, H) / 2;
  const reveal = path => { ctx.drawImage(A, 0, 0, W, H); ctx.save(); ctx.beginPath(); path(); ctx.clip(); ctx.drawImage(B, 0, 0, W, H); ctx.restore(); };
  switch (type) {
    case 'black': case 'white': {
      ctx.drawImage(p < 0.5 ? A : B, 0, 0, W, H);
      ctx.globalAlpha = p < 0.5 ? p * 2 : (1 - p) * 2; ctx.fillStyle = type === 'black' ? '#000' : '#fff'; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1; break;
    }
    case 'blur': {
      const b = Math.sin(p * Math.PI) * Math.max(W, H) * 0.012;
      ctx.filter = `blur(${b.toFixed(1)}px)`; ctx.drawImage(A, 0, 0, W, H); ctx.globalAlpha = e; ctx.drawImage(B, 0, 0, W, H); ctx.globalAlpha = 1; ctx.filter = 'none'; break;
    }
    case 'push': ctx.drawImage(A, -e * W, 0, W, H); ctx.drawImage(B, (1 - e) * W, 0, W, H); break;
    case 'pushright': ctx.drawImage(A, e * W, 0, W, H); ctx.drawImage(B, -(1 - e) * W, 0, W, H); break;
    case 'slideup': ctx.drawImage(A, 0, -e * H, W, H); ctx.drawImage(B, 0, (1 - e) * H, W, H); break;
    case 'pushdown': ctx.drawImage(A, 0, e * H, W, H); ctx.drawImage(B, 0, -(1 - e) * H, W, H); break;
    case 'coverleft': ctx.drawImage(A, 0, 0, W, H); ctx.drawImage(B, (1 - e) * W, 0, W, H); break;
    case 'coverright': ctx.drawImage(A, 0, 0, W, H); ctx.drawImage(B, -(1 - e) * W, 0, W, H); break;
    case 'wipe': reveal(() => ctx.rect(0, 0, e * W, H)); break;
    case 'wipeleft': reveal(() => ctx.rect((1 - e) * W, 0, e * W + 1, H)); break;
    case 'wipeup': reveal(() => ctx.rect(0, (1 - e) * H, W, e * H + 1)); break;
    case 'wipedown': reveal(() => ctx.rect(0, 0, W, e * H)); break;
    case 'zoom': { ctx.drawImage(A, 0, 0, W, H); const s = 0.7 + 0.3 * e; ctx.globalAlpha = Math.min(1, p * 1.6); ctx.drawImage(B, W * (1 - s) / 2, H * (1 - s) / 2, W * s, H * s); ctx.globalAlpha = 1; break; }
    case 'zoomout': { ctx.drawImage(B, 0, 0, W, H); const s = 1 - 0.35 * e; ctx.globalAlpha = 1 - e; ctx.drawImage(A, W * (1 - s) / 2, H * (1 - s) / 2, W * s, H * s); ctx.globalAlpha = 1; break; }
    case 'zoomblur': { ctx.drawImage(B, 0, 0, W, H); const s = 1 + 0.6 * e; ctx.globalAlpha = 1 - e; ctx.filter = `blur(${(e * W * 0.01).toFixed(1)}px)`; ctx.drawImage(A, W * (1 - s) / 2, H * (1 - s) / 2, W * s, H * s); ctx.filter = 'none'; ctx.globalAlpha = 1; break; }
    case 'spin': { ctx.drawImage(A, 0, 0, W, H); ctx.save(); ctx.translate(cx, cy); ctx.rotate(-(1 - e) * Math.PI / 2); const s = 0.4 + 0.6 * e; ctx.scale(s, s); ctx.globalAlpha = Math.min(1, p * 2); ctx.drawImage(B, -cx, -cy, W, H); ctx.restore(); ctx.globalAlpha = 1; break; }
    case 'circle': reveal(() => ctx.arc(cx, cy, e * hyp, 0, Math.PI * 2)); break;
    case 'circleclose': { ctx.drawImage(B, 0, 0, W, H); ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, (1 - e) * hyp, 0, Math.PI * 2); ctx.clip(); ctx.drawImage(A, 0, 0, W, H); ctx.restore(); break; }
    case 'diamond': { const r = e * (cx + cy); reveal(() => { ctx.moveTo(cx, cy - r); ctx.lineTo(cx + r, cy); ctx.lineTo(cx, cy + r); ctx.lineTo(cx - r, cy); ctx.closePath(); }); break; }
    case 'clock': reveal(() => { ctx.moveTo(cx, cy); ctx.arc(cx, cy, hyp * 1.05, -Math.PI / 2, -Math.PI / 2 + e * Math.PI * 2); ctx.closePath(); }); break;
    case 'barn': reveal(() => ctx.rect(cx - e * cx, 0, e * W, H)); break;
    case 'barnv': reveal(() => ctx.rect(0, cy - e * cy, W, e * H)); break;
    case 'blinds': { const n = 10, h = H / n; reveal(() => { for (let k = 0; k < n; k++) ctx.rect(0, k * h, W, e * h + 0.5); }); break; }
    case 'checker': {
      const cols = 8, rows = Math.max(4, Math.round(8 * H / W)), cw = W / cols, ch = H / rows;
      reveal(() => { for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) { const d = (i + j) / (cols + rows - 2) * 0.5, c = clamp((p - d) / 0.5, 0, 1); if (c > 0) ctx.rect(i * cw + cw * (1 - c) / 2, j * ch + ch * (1 - c) / 2, cw * c + 0.5, ch * c + 0.5); } });
      break;
    }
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
  const pos = lg.pos || 'tr';
  let x = pos[1] === 'l' ? m : W - m - w, y = pos[0] === 't' ? m : H - m - h;
  if (pos === 'orig' && lg.rect) { x = lg.rect.x * W; y = lg.rect.y * H; } // 照原圖設計的位置（大小用「大小」滑桿）
  ctx.save(); ctx.globalAlpha = lg.opacity ?? 0.85; ctx.drawImage(img, x, y, w, h); ctx.restore();
}
