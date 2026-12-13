import { Input, ALL_FORMATS, BlobSource, CanvasSink } from './vendor/mediabunny.min.mjs';
import { transcribe, SVC, gpuReady, redo as asrRedo, loadPcm, loadRange } from './asr.js';
import { findIssues, alignSubs, speechThr, redoRanges, dedupeLoops, charCount } from './subcheck.js';
import { FONTS, fontCss, drawVisual, drawTitle, drawSubtitle, ensureFonts, COLOR0, COLOR_PRESETS, COLOR_GROUPS, COLOR_SLIDERS, hasColor, FITS, KENBURNS, TRANSITIONS, compose, SUB_PRESETS, OV_STYLES, OV_ANIMS, drawOverlay, LOGO_POS, drawLogo, gradedPixels, canGrade } from './render.js';
import { analyzeAudio, toB64, fromB64, ENV_RATE, autoThreshold, speechRanges, waveformImage } from './analyze.js';
import { exportVideo, codecSupported, aacSupported } from './export.js';
import * as Cloud from './cloud.js';
import * as NLE from './nle.js';
import * as Match from './colormatch.js';

const F = window.SRTFMT;
const $ = id => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const uid = () => Math.random().toString(36).slice(2, 10);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fmtTC = (s, fr = true) => { s = Math.max(0, s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = Math.floor(s % 60), cs = Math.floor((s % 1) * 100), p = n => String(n).padStart(2, '0'); return h + ':' + p(m) + ':' + p(x) + (fr ? '.' + p(cs) : ''); };
const fmtShort = s => { s = Math.max(0, s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60, p = n => String(n).padStart(2, '0'); return h ? h + ':' + p(m) + ':' + p(Math.floor(x)) : m + ':' + p(Math.floor(x)) + (x % 1 ? '.' + Math.round((x % 1) * 10) : ''); };
const fmtDur = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ' 小時 ' : '') + (h || m ? m + ' 分 ' : '') + x + ' 秒'; };
const fmtSize = b => b > 1e9 ? (b / 1e9).toFixed(2) + ' GB' : b > 1e7 ? (b / 1e6).toFixed(0) + ' MB' : (b / 1e6).toFixed(1) + ' MB';
const icon = n => `<svg class="i" aria-hidden="true"><use href="#i-${n}"/></svg>`;
function toast(t, ms = 2200) { const el = $('toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('on'), ms); }
function ask(msg, okText = '確定') {
  return new Promise(res => {
    const d = $('askDlg'); $('askMsg').textContent = msg; $('askOk').textContent = okText;
    const done = v => { d.close(); res(v); };
    $('askOk').onclick = () => done(true); $('askNo').onclick = () => done(false);
    d.oncancel = e => { e.preventDefault(); done(false); };
    d.showModal(); $('askOk').focus();
  });
}
const store = { get(k, d) { try { const v = localStorage.getItem('vedit.' + k); return v == null ? d : v; } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem('vedit.' + k, v); } catch (e) {} } };

/* =========================================================
   儲存（IndexedDB）：專案內容 + 影片檔的「捷徑」
   ========================================================= */
const DB = (() => {
  let p = null;
  const open = () => p || (p = new Promise((res, rej) => { const r = indexedDB.open('vedit', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }));
  const run = async (mode, fn) => { try { const db = await open(); return await new Promise((res, rej) => { const t = db.transaction('kv', mode), r = fn(t.objectStore('kv')); t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error); }); } catch (e) { console.warn('儲存失敗', e); return null; } };
  return { get: k => run('readonly', s => s.get(k)), put: (k, v) => run('readwrite', s => s.put(v, k)), del: k => run('readwrite', s => s.delete(k)) };
})();

/* =========================================================
   專案資料
   ========================================================= */
const RATIOS = { '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1080, 1080], '4:5': [1080, 1350] };
let P = newProject();
const files = new Map();   // assetId -> File（不存進資料庫）
const handles = new Map(); // assetId -> FileSystemFileHandle
function defaultSubStyle() {
  const base = { size: 5.5, pos: 7, font: 'Noto Sans TC', bold: true, color: '#ffffff', outline: '#000000', outW: 18, box: 'none' };
  try { const d = JSON.parse(localStorage.getItem('vedit.subStyleDefault') || 'null'); if (d) return { ...base, ...d }; } catch (e) {}
  return base;
}
function newProject() {
  return { v: 1, id: uid(), name: '未命名專案', ratio: '16:9', assets: [], main: [], music: [], overlays: [], markers: [], logo: null, endFade: 0, subStyle: defaultSubStyle(), t: 0 };
}
const asset = id => P.assets.find(a => a.id === id);
const even = v => Math.max(2, Math.round(v / 2) * 2);
/* 「原比例」：用時間軸上第一支影片的寬高 */
function origSize() {
  for (const it of P.main) if (it.type === 'clip' || it.type === 'image') { const a = asset(it.assetId); if (a && a.width && a.height) return [a.width, a.height]; }
  const a = P.assets.find(x => x.width && x.height); return a ? [a.width, a.height] : [1920, 1080];
}
function ratioSize(key) {
  if (key === 'orig') { const [w, h] = origSize(), s = Math.min(1, 1920 / Math.max(w, h)); return [even(w * s), even(h * s)]; }
  return RATIOS[key] || RATIOS['16:9'];
}
const dims = () => ratioSize(P.ratio);
const ratioLabel = k => k === 'orig' ? '原比例' : k;
const sp = it => it.speed || 1;
const itemDur = it => it.type === 'clip' ? (it.out - it.in) / sp(it) : it.dur;
const srcAt = (it, t) => it.in + (t - it._s) * sp(it);      // 時間軸時間 → 原始影片時間
const tlOf = (it, src) => it._s + (src - it.in) / sp(it);   // 原始影片時間 → 時間軸時間
const musicEnd = m => m.start + m.dur;
function layout() { let t = 0; for (const it of P.main) { it._s = t; t += itemDur(it); } return t; }
let total = 0;
function itemAt(t) {
  for (let i = 0; i < P.main.length; i++) { const it = P.main[i]; if (t < it._s + itemDur(it) - 1e-6) return i; }
  return P.main.length - 1;
}

/* 時間軸上的字幕（字幕跟著原始影片走，剪接後自動對齊） */
let subsCache = null;
function tlSubs() {
  if (subsCache) return subsCache;
  const out = [];
  for (const it of P.main) {
    if (it.type !== 'clip') continue;
    const a = asset(it.assetId); if (!a || !a.subs) continue;
    for (const s of a.subs) {
      if (s.end <= it.in || s.start >= it.out) continue;
      out.push({ s: tlOf(it, Math.max(s.start, it.in)), e: tlOf(it, Math.min(s.end, it.out)), text: s.text, aid: a.id, sid: s.id, iid: it.id });
    }
  }
  return (subsCache = out);
}
function subAt(list, t) {
  let lo = 0, hi = list.length - 1, ans = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (list[m].s <= t) { ans = m; lo = m + 1; } else hi = m - 1; }
  return ans >= 0 && list[ans].e > t ? ans : -1;
}

/* 章節標記：放在影片上的會跟著原始影片走（和字幕一樣） */
let mkCache = null;
function tlMarkers() {
  if (mkCache) return mkCache;
  const out = [];
  for (const m of P.markers || []) {
    if (m.aid) { for (const it of P.main) if (it.type === 'clip' && it.assetId === m.aid && m.src >= it.in - 1e-6 && m.src < it.out) out.push({ t: tlOf(it, m.src), name: m.name, id: m.id }); }
    else if (m.iid) { const it = P.main.find(x => x.id === m.iid); if (it) out.push({ t: it._s + Math.min(m.off, itemDur(it)), name: m.name, id: m.id }); }
  }
  out.sort((a, b) => a.t - b.t); return (mkCache = out);
}

/* =========================================================
   復原 / 重做 + 自動儲存
   ========================================================= */
const undoStack = [], redoStack = [];
const snap = () => JSON.stringify({ main: P.main, music: P.music, overlays: P.overlays, markers: P.markers, logo: P.logo ? { ...P.logo, img: undefined, raw: undefined } : null, endFade: P.endFade, subs: Object.fromEntries(P.assets.map(a => [a.id, a.subs || null])), ratio: P.ratio, subStyle: P.subStyle });
function restore(s) {
  const o = JSON.parse(s); P.main = o.main; P.music = o.music || []; P.overlays = o.overlays || []; P.markers = o.markers || []; P.endFade = o.endFade || 0; P.ratio = o.ratio; P.subStyle = o.subStyle;
  const img = P.logo && P.logo.img, raw = P.logo && P.logo.raw; P.logo = o.logo ? { ...o.logo, img: o.logo.img || img, raw: o.logo.raw || raw } : null; if (P.logo && !P.logo.img) P.logo = null;
  for (const a of P.assets) if (a.id in o.subs) a.subs = o.subs[a.id];
}
let pendingSnap = null;
function commit() { undoStack.push(snap()); if (undoStack.length > 150) undoStack.shift(); redoStack.length = 0; }
function beginEdit() { pendingSnap = snap(); }
function endEdit() { if (pendingSnap && pendingSnap !== snap()) { undoStack.push(pendingSnap); redoStack.length = 0; } pendingSnap = null; changed(); }
function undo() { if (!undoStack.length) return; redoStack.push(snap()); restore(undoStack.pop()); afterRestore(); toast('已復原'); }
function redo() { if (!redoStack.length) return; undoStack.push(snap()); restore(redoStack.pop()); afterRestore(); toast('已重做'); }
function afterRestore() { try { bindSubStyle(); } catch (e) {} if (sel && sel.kind === 'item' && !P.main.find(i => i.id === sel.id)) sel = null; if (sel && sel.kind === 'music' && !P.music.find(i => i.id === sel.id)) sel = null; if (sel && sel.kind === 'ov' && !P.overlays.find(i => i.id === sel.id)) sel = null; if (sel && sel.kind === 'mk' && !P.markers.find(i => i.id === sel.id)) sel = null; applyRatio(); changed(); }

let saveT = null;
function changed(opts = {}) {
  subsCache = null; issCache = null; duckCache = null; mkCache = null;
  const prevTotal = total; total = layout();
  // 背景音樂原本放到影片結尾的，影片變長變短時跟著調整
  if (prevTotal > 0 && Math.abs(prevTotal - total) > 0.01) for (const m of P.music) if (Math.abs(musicEnd(m) - prevTotal) < 0.15 && total > m.start + 0.5) m.dur = total - m.start;
  if (P.t > total) P.t = total;
  renderTimeline(); renderInspector(); renderAssets();
  if (!opts.keepSubs) renderSubList();
  $('undoBtn').disabled = !undoStack.length; $('redoBtn').disabled = !redoStack.length;
  $('emptyHint').hidden = P.main.length > 0;
  { const has = P.assets && P.assets.length > 0; $('emptyNew').hidden = has; $('emptyDesk').hidden = has; $('emptyHas').hidden = !has; }
  $('tcTotal').textContent = fmtTC(total);
  if (!playing) seekPreview();
  scheduleSave();
}
let cloudDirty = false;
function scheduleSave() {
  P.updated = Date.now(); cloudDirty = true;
  $('saveState').textContent = '儲存中…';
  clearTimeout(saveT); saveT = setTimeout(saveNow, 700);
}
async function saveNow() {
  const data = JSON.parse(JSON.stringify(P, (k, v) => k.startsWith('_') ? undefined : v));
  await DB.put('proj:' + P.id, data);
  const list = (await DB.get('projList')) || [];
  const e = { id: P.id, name: P.name, updated: Date.now(), backup: P.lastBackup || 0, dur: total, clips: P.main.length, poster: (P.assets.find(a => a.poster) || {}).poster || '' };
  const i = list.findIndex(x => x.id === P.id); if (i >= 0) list[i] = e; else list.unshift(e);
  await DB.put('projList', list); await DB.put('currentProj', P.id);
  autoVersion(data);
  $('saveState').textContent = '已自動儲存';
  if (cloudDirty) scheduleCloud();
}

/* =========================================================
   Google 雲端硬碟同步
   ========================================================= */
let cloudT = null, cloudBusy = false, cloudLast = 0, cloudErr = '';
const cloudAuto = () => store.get('cloudAuto', '1') === '1';
function cloudState() {
  const el = $('cloudState'); if (!el) return;
  if (!Cloud.cloudAvailable() || !Cloud.wasConnected()) { el.hidden = true; return; }
  el.hidden = false;
  el.classList.toggle('warn', !!cloudErr || !Cloud.isOnline());
  el.innerHTML = icon('cloud') + (cloudBusy ? '同步中…' : cloudErr ? (Cloud.isOnline() ? '同步失敗' : '雲端未連線') : !Cloud.isOnline() ? '雲端未連線' : cloudLast ? '雲端已同步 ' + new Date(cloudLast).toTimeString().slice(0, 5) : '雲端已連線');
  el.title = cloudErr || (Cloud.isOnline() ? '已連線 ' + Cloud.cloudEmail() + '，剪接進度會自動存到 Google 雲端硬碟' : '按一下重新連線 Google 雲端硬碟');
}
function scheduleCloud() {
  if (!Cloud.isOnline() || !cloudAuto()) { cloudState(); return; }
  clearTimeout(cloudT); cloudT = setTimeout(syncCloud, Math.max(3000, 20000 - (Date.now() - cloudLast)));
}
async function syncCloud(manual) {
  if (cloudBusy) return;
  try {
    if (manual && !Cloud.isOnline()) await Cloud.connect(true);
    if (!Cloud.isOnline()) { cloudErr = ''; cloudState(); return; }
    cloudBusy = true; cloudErr = ''; cloudState();
    cloudDirty = false;
    await Cloud.uploadProject(serialize());
    cloudLast = Date.now();
    if (manual) toast('已存到 Google 雲端硬碟「Q Cut 剪接進度」資料夾');
  } catch (e) { console.warn(e); cloudErr = e.message; cloudDirty = true; if (manual) toast(e.message, 4000); }
  finally { cloudBusy = false; cloudState(); }
}
$('cloudState').onclick = () => syncCloud(true);
async function flushCloud() { if (cloudDirty && Cloud.isOnline() && cloudAuto()) { clearTimeout(cloudT); await syncCloud(); } }

/* =========================================================
   素材：加入影片、讀資訊、縮圖
   ========================================================= */
const isImageFile = f => /^image\/(jpeg|png|webp|gif|bmp|avif)/.test(f.type) || /\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(f.name);
const isMedia = f => /^(video|audio)\//.test(f.type) || /\.(mp4|mov|mkv|webm|m4v|mts|m2ts|mp3|m4a|aac|wav|flac|ogg)$/i.test(f.name) || isImageFile(f);
/* 圖片：解碼一次後重複使用 */
const bitmaps = new Map();
function bitmapFor(aid) {
  let b = bitmaps.get(aid);
  if (!b && files.has(aid)) { b = { img: null, p: createImageBitmap(files.get(aid)).then(x => { b.img = x; if (!playing) draw(); return x; }).catch(e => { console.warn(e); }) }; bitmaps.set(aid, b); }
  return b;
}
async function probeImage(file) {
  const bm = await createImageBitmap(file);
  const c = document.createElement('canvas'), h = 90; c.height = h; c.width = Math.max(1, Math.round(bm.width * h / bm.height));
  c.getContext('2d').drawImage(bm, 0, 0, c.width, c.height);
  const info = { isImage: true, duration: 5, hasVideo: false, hasAudio: false, width: bm.width, height: bm.height, poster: c.toDataURL('image/jpeg', 0.75) };
  bm.close && bm.close(); return info;
}
async function probe(file) {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  try {
    const vt = await input.getPrimaryVideoTrack(), at = await input.getPrimaryAudioTrack();
    let duration = 0; try { duration = await input.computeDuration(); } catch (e) {}
    const info = { duration, hasVideo: !!vt, hasAudio: !!at, width: vt ? vt.displayWidth : 0, height: vt ? vt.displayHeight : 0, poster: '' };
    if (vt && await vt.canDecode()) {
      try {
        const sink = new CanvasSink(vt, { height: 90 });
        const wc = await sink.getCanvas(Math.min(1, duration / 3)) || await sink.getCanvas(0);
        if (wc) { const c = document.createElement('canvas'); c.width = wc.canvas.width; c.height = wc.canvas.height; c.getContext('2d').drawImage(wc.canvas, 0, 0); info.poster = c.toDataURL('image/jpeg', 0.7); }
      } catch (e) { console.warn(e); }
    } else if (vt) info.cantDecode = vt.codec || '未知';
    return info;
  } finally { try { input.dispose && input.dispose(); } catch (e) {} }
}
async function addFiles(list, hs) {
  const arr = [...list].map((f, i) => [f, hs ? hs[i] : null]).filter(([f]) => isMedia(f));
  if (!arr.length) { toast('沒有可用的影片、聲音或圖片檔'); return; }
  arr.sort((a, b) => a[0].name.localeCompare(b[0].name, 'zh-Hant', { numeric: true }));
  let added = 0, relinked = 0;
  const firstProject = !P.main.length;
  for (const [f, h] of arr) {
    const ex = P.assets.find(a => a.name === f.name && a.size === f.size);
    if (ex) { if (!files.has(ex.id)) { files.set(ex.id, f); if (h) { handles.set(ex.id, h); DB.put('h:' + ex.id, h); } relinked++; } continue; }
    const a = { id: uid(), name: f.name, size: f.size, duration: 0, subs: null, raw: { segs: [], until: 0, done: false } };
    files.set(a.id, f); if (h) { handles.set(a.id, h); DB.put('h:' + a.id, h); }
    a._st = '讀取中…'; P.assets.push(a); renderAssets();
    try {
      Object.assign(a, isImageFile(f) ? await probeImage(f) : await probe(f));
      if (!a.duration) throw new Error('讀不到影片長度');
      a._st = '';
      if (firstProject && a.hasVideo && a.width && a.height && P.assets.length === 1) {
        const ar = a.width / a.height, std = Object.entries(RATIOS).find(([, [w, h]]) => Math.abs(ar / (w / h) - 1) < 0.03);
        P.ratio = std ? std[0] : 'orig'; applyRatio();
      }
      commit();
      if (a.isImage) { P.main.push(newImageItem(a)); added++; }
      else if (a.hasVideo) { P.main.push({ id: uid(), type: 'clip', assetId: a.id, in: 0, out: a.duration }); added++; }
      else if (P.main.length) { const len = total > 0 ? total : a.duration; P.music.push({ id: uid(), assetId: a.id, start: 0, in: 0, out: a.duration, dur: len, volume: 0.35, duck: true, duckLevel: 0.25, fadeIn: 2, fadeOut: 3 }); toast('「' + a.name + '」是聲音檔，已放到背景音樂'); }
      else toast('「' + a.name + '」是聲音檔，先加入影片後，再按它的「當背景音樂」');
      if (a.hasAudio) queueEnv(a.id);
      if (a.cantDecode) a._st = '這台電腦的瀏覽器無法播放這個影片格式（' + a.cantDecode + '）';
    } catch (e) { console.error(e); a._st = '無法讀取：' + e.message; a._err = true; }
    changed();
  }
  if (added) { toast('已加入 ' + added + ' 支，放在時間軸最後面'); autoZoom(); }
  if (relinked) { toast('已重新連結 ' + relinked + ' 支影片'); refreshRelink(); ensureEnvAll(); changed(); }
}
const newImageItem = a => ({ id: uid(), type: 'image', assetId: a.id, dur: 5, kb: 'in' });
async function pickFiles() {
  if (window.showOpenFilePicker) {
    try {
      const hs = await showOpenFilePicker({ multiple: true, types: [{ description: '影片、聲音或圖片', accept: { 'image/*': ['.jpg', '.jpeg', '.png', '.webp', '.gif'], 'video/*': ['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.mts'], 'audio/*': ['.mp3', '.m4a', '.aac', '.wav', '.flac', '.ogg'] } }] });
      const fs = await Promise.all(hs.map(h => h.getFile()));
      return addFiles(fs, hs);
    } catch (e) { if (e.name === 'AbortError') return; }
  }
  $('fileInput').click();
}
$('drop').onclick = pickFiles;
$('emptyAdd').onclick = pickFiles;
{ const v = $('viewer'); v.addEventListener('dragover', () => v.classList.add('over')); v.addEventListener('dragleave', () => v.classList.remove('over')); window.addEventListener('drop', () => v.classList.remove('over')); }
$('drop').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickFiles(); } };
$('fileInput').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
const dropEl = $('drop');
dropEl.ondragover = e => { e.preventDefault(); dropEl.classList.add('over'); };
dropEl.ondragleave = () => dropEl.classList.remove('over');
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', async e => {
  e.preventDefault(); dropEl.classList.remove('over');
  { const fs = [...(e.dataTransfer.files || [])], q = fs.find(f => /\.qcut(\.json)?$/i.test(f.name)); if (q) return importProjectFile(q); }
  const items = [...(e.dataTransfer.items || [])];
  if (items.length && items[0].getAsFileSystemHandle) {
    try {
      const hs = (await Promise.all(items.map(i => i.kind === 'file' ? i.getAsFileSystemHandle() : null))).filter(h => h && h.kind === 'file');
      if (hs.length) { const fs = await Promise.all(hs.map(h => h.getFile())); return addFiles(fs, hs); }
    } catch (err) {}
  }
  addFiles(e.dataTransfer.files);
});

/* 聲音分析（背景慢慢做，做完時間軸會出現波形） */
const envQueue = []; let envRunning = false;
function loadEnv(a) { if (a.env && !a._env) { try { a._env = fromB64(a.env); a._wave = waveformImage(a._env); } catch (e) {} } }
function queueEnv(id) { if (!envQueue.includes(id)) envQueue.push(id); runEnv(); }
async function runEnv() {
  if (envRunning) return; envRunning = true;
  while (envQueue.length) {
    const id = envQueue.shift(), a = asset(id);
    if (!a || a.env || !files.has(id) || !a.hasAudio) continue;
    try {
      a._ast = '分析聲音 0%'; renderAssets();
      const env = await analyzeAudio(files.get(id), p => { a._ast = '分析聲音 ' + Math.round(p * 100) + '%'; renderAssetsThrottled(); });
      if (env) { a.env = toB64(env); a._env = env; a._wave = waveformImage(env); }
    } catch (e) { console.warn('聲音分析失敗', e); }
    a._ast = ''; changed();
  }
  envRunning = false;
}
const envReady = a => !!(a && a._env);
function ensureEnvAll() { for (const a of P.assets) { loadEnv(a); if (!a.env && a.hasAudio && files.has(a.id)) queueEnv(a.id); } }

function missingAssets() { return P.assets.filter(a => !files.has(a.id) && !a._err); }
function refreshRelink() {
  const miss = missingAssets(), box = $('relink');
  if (!miss.length) { box.hidden = true; return; }
  box.hidden = false;
  const canAuto = miss.some(a => handles.has(a.id));
  box.innerHTML = '<b>有 ' + miss.length + ' 支影片要重新連結</b><br>網頁重新打開後，瀏覽器需要你再允許一次讀取影片。' +
    '<div class="row wrap" style="margin-top:8px">' + (canAuto ? '<button class="btn sm primary" id="relinkAuto">允許讀取</button>' : '') +
    '<button class="btn sm" id="relinkPick">選擇影片檔</button></div>';
  if (canAuto) $('relinkAuto').onclick = async () => {
    let ok = 0;
    for (const a of miss) {
      const h = handles.get(a.id); if (!h) continue;
      try { if ((await h.requestPermission({ mode: 'read' })) === 'granted') { const f = await h.getFile(); if (f.size === a.size) { files.set(a.id, f); ok++; } } } catch (e) {}
    }
    toast(ok ? '已重新連結 ' + ok + ' 支影片' : '沒有成功，請改用「選擇影片檔」');
    refreshRelink(); ensureEnvAll(); changed();
  };
  $('relinkPick').onclick = pickFiles;
}

function renderAssets() {
  { const has = P.assets.length > 0; $('emptyNew').hidden = has; $('emptyDesk').hidden = has; $('emptyHas').hidden = !has; }
  const ul = $('assetList'); ul.textContent = '';
  for (const a of P.assets) {
    const li = document.createElement('li'); li.className = 'asset' + (files.has(a.id) ? '' : ' missing');
    const st = a._st || a._ast || (!files.has(a.id) ? '需要重新連結' : a.raw && a.raw.done ? '字幕完成 · ' + (a.subs ? a.subs.length : 0) + ' 句' : a.subs && a.subs.length ? '已匯入字幕 · ' + a.subs.length + ' 句' : a.raw && a.raw.until > 0 ? '字幕做到 ' + fmtShort(a.raw.until) + '（可接續）' : '');
    const kind = a.isImage ? 'photo' : a.hasVideo ? 'film' : 'music';
    li.innerHTML = `<div class="thumb${a.poster ? '' : ' np'}" style="background-image:url('${a.poster || ''}')">${a.poster ? '' : icon(kind)}${a.duration && !a.isImage ? `<span class="dur">${fmtShort(a.duration)}</span>` : ''}</div>
      <div class="nm" title="${esc(a.name)}">${esc(a.name)}</div>
      <div class="meta">${a.isImage ? '照片 · ' + a.width + '×' + a.height : a.hasVideo ? '影片' : '聲音'}${a.size ? ' · ' + fmtSize(a.size) : ''}</div>
      <button class="ibtn more" aria-label="更多動作" title="更多">${icon('more')}</button>
      ${st ? `<div class="st${a._err ? ' err' : ''}">${esc(st)}</div>` : ''}
      ${a._p != null ? `<div class="bar"><i style="width:${(a._p * 100).toFixed(1)}%"></i></div>` : ''}
      <div class="acts"></div>`;
    const acts = li.querySelector('.acts');
    const mk = (ic, t, fn, cls = '') => { const b = document.createElement('button'); b.className = 'btn sm ' + cls; b.innerHTML = icon(ic) + esc(t); b.onclick = fn; acts.append(b); return b; };
    const more = [];
    if (!a._err && a.duration) {
      if (a.isImage) { mk('plus', '加到時間軸', () => { commit(); P.main.push(newImageItem(a)); changed(); toast('已加到最後面'); }); more.push(['設為 Logo', () => setLogoFromFile(files.get(a.id))]); }
      if (a.hasVideo) mk('plus', '加到時間軸', () => { commit(); P.main.push({ id: uid(), type: 'clip', assetId: a.id, in: 0, out: a.duration }); changed(); toast('已加到最後面'); });
      if (a.hasAudio && !a.hasVideo) mk('music', '當背景音樂', () => addMusic(a));
      else if (a.hasAudio) more.push(['當背景音樂', () => addMusic(a)]);
      if (a.hasAudio) {
        if (asrQueue.includes(a.id) || asrRunning === a.id) mk('x', '停止字幕', () => stopAsr(a.id));
        else mk('spark', a.raw && a.raw.done ? '重新產生字幕' : a.raw && a.raw.until > 0 ? '接續產生字幕' : '自動字幕', () => queueAsr(a.id), a.raw && a.raw.done ? '' : 'primary');
      }
      if (a.hasVideo || a.hasAudio) more.push(['匯入 SRT 字幕…', () => pickSrt(a.id)]);
    }
    more.push(['移除這個素材', () => removeAsset(a), true]);
    const mb = li.querySelector('.more');
    mb.onclick = e => {
      e.stopPropagation(); document.querySelectorAll('.menu.tmp').forEach(m => m.remove());
      const m = document.createElement('div'); m.className = 'menu tmp right'; m.style.top = '36px'; m.style.right = '8px';
      for (const [t, fn, danger] of more) { const b = document.createElement('button'); b.innerHTML = `<b${danger ? ' style="color:var(--warn)"' : ''}>${esc(t)}</b>`; b.onclick = () => { m.remove(); fn(); }; m.append(b); }
      li.style.position = 'relative'; li.append(m);
      setTimeout(() => document.addEventListener('click', function h(ev) { if (!m.contains(ev.target)) { m.remove(); document.removeEventListener('click', h); } }), 0);
    };
    ul.append(li);
  }
}
async function removeAsset(a) {
  const used = P.main.filter(i => i.assetId === a.id).length + P.music.filter(i => i.assetId === a.id).length;
  if (!await ask('移除「' + a.name + '」？' + (used ? '\n時間軸上用到它的 ' + used + ' 段也會一起刪掉。' : '') + '\n（原始影片檔不會被刪）')) return;
  stopAsr(a.id);
  commit();
  P.main = P.main.filter(i => i.assetId !== a.id);
  P.music = P.music.filter(i => i.assetId !== a.id);
  P.assets = P.assets.filter(x => x !== a);
  files.delete(a.id); handles.delete(a.id); DB.del('h:' + a.id);
  const v = vids.get(a.id); if (v) { v.pause(); URL.revokeObjectURL(v.src); vids.delete(a.id); }
  bitmaps.delete(a.id);
  if (sel && sel.aid === a.id) sel = null;
  refreshRelink(); changed();
}

/* =========================================================
   自動字幕（排隊，一支一支做）
   ========================================================= */
const asrQueue = []; let asrRunning = null, asrCtrl = null;
function asrCfg() {
  return { engine: store.get('engine', 'local'), model: $('model').value, apiUrl: $('apiUrl').value.trim(), apiModel: $('apiModel').value.trim(), apiKey: $('apiKey').value.trim() };
}
function buildOpts() {
  const rules = F.parseRules($('rules').value);
  $('ruleErr').textContent = rules.errors.join('；'); $('ruleErr').className = 'hint' + (rules.errors.length ? ' warn' : '');
  return { max: Math.max(6, parseInt($('maxLen').value) || 15), fillers: $('fillers').value.split(/[\s,，、]+/).filter(Boolean), rules };
}
/* ---------- 阿拉伯數字 → 中文數字 ---------- */
const ZD = '零一二三四五六七八九', ZU = ['', '十', '百', '千'], ZB = ['', '萬', '億', '兆'];
function intZh(str) {
  str = str.replace(/^0+(?=\d)/, ''); if (str === '0') return '零';
  if (str.length > 16) return [...str].map(d => ZD[d]).join('');
  const groups = []; for (let i = str.length; i > 0; i -= 4) groups.unshift(str.slice(Math.max(0, i - 4), i));
  let out = '', zero = false;
  groups.forEach((g, gi) => {
    const big = ZB[groups.length - 1 - gi]; let part = '';
    g = g.padStart(4, '0');
    for (let i = 0; i < 4; i++) {
      const d = +g[i];
      if (d === 0) { zero = part !== '' || out !== ''; continue; }
      if (zero) { part += '零'; zero = false; }
      part += ZD[d] + ZU[3 - i];
    }
    if (part) out += part + big; else if (out) zero = true;
  });
  return out.replace(/^一十/, '十');
}
const digitsZh = s => [...s].map(d => '〇一二三四五六七八九'[d]).join('');
function numToZh(text) {
  return String(text)
    .replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/(\d+(?:\.\d+)?)\s*[%％]/g, (m, n) => '百分之' + numToZh(n))
    .replace(/(\d{4})(?=\s*年)/g, (m, y) => digitsZh(y))
    .replace(/(\d{1,2}):(\d{2})(?!\d)/g, (m, h, mi) => intZh(h) + '點' + (+mi ? intZh(mi) + '分' : ''))
    .replace(/(\d+)\.(\d+)/g, (m, a, b) => intZh(a) + '點' + [...b].map(d => ZD[d]).join(''))
    .replace(/\d+/g, n => n.length >= 5 && /^0/.test(n) ? digitsZh(n) : intZh(n));
}
$('cnNum').checked = store.get('cnNum', '0') === '1';
$('cnNum').onchange = e => store.set('cnNum', e.target.checked ? '1' : '0');
const finishText = t => $('cnNum').checked ? numToZh(t) : t;
const buildSubs = segs => F.build(segs, buildOpts()).map(e => ({ id: uid(), start: e.start, end: e.end, text: finishText(e.text) }));
/* 重新辨識的結果：字比原本多才換掉（沒字的地方直接補上） */
function mergeRedo(segs, ranges, res) {
  let out = segs.slice(), fixed = 0;
  ranges.forEach(([ra, rb], i) => {
    const N = (res[i] || []).map(g => ({ ...g, text: dedupeLoops(g.text) })).filter(g => g.text && g.text.trim() && g.end > g.start);
    const mid = g => (g.start + g.end) / 2, inR = g => mid(g) >= ra && mid(g) < rb;
    const old = out.filter(inR), oc = old.reduce((n, g) => n + charCount(g.text), 0);
    const keep = old.length ? N : N.filter(g => mid(g) >= ra + 0.25 && mid(g) <= rb - 0.25 || N.length === 1);
    const nc = keep.reduce((n, g) => n + charCount(g.text), 0);
    if (!nc || nc <= oc * 1.15 + 1) return;
    out = out.filter(g => !inR(g)).concat(keep); fixed++;
  });
  out.sort((p, q) => p.start - q.start);
  return { segs: out, fixed };
}
/* ---------- 字幕檢查：黃色標出可能漏字、錯位的地方 ---------- */
let issCache = null;
function issuesOf(a) {
  if (!a || !a._env || !a.subs || !a.subs.length) return null;
  if (a._iss && a._issKey === issKey(a)) return a._iss;
  const r = findIssues(a.subs, a._env, speechThr(a._env)), ok = new Set(a.ok || []);
  const res = { gaps: r.gaps.filter(g => !ok.has('g' + g[0].toFixed(1))), bad: new Map() };
  r.low.forEach(i => { if (!ok.has(a.subs[i].id)) res.bad.set(a.subs[i].id, '這句說了比較久，字卻很少，可能有漏字'); });
  r.silent.forEach(i => { if (!ok.has(a.subs[i].id)) res.bad.set(a.subs[i].id, '這句的時間幾乎沒有聲音，可能時間跑掉或是多出來的字'); });
  a._iss = res; a._issKey = issKey(a); return res;
}
const issKey = a => a.subs.length + '|' + a.subs.map(x => x.start.toFixed(2) + x.end.toFixed(2) + x.text.length).join(',').length + '|' + a.subs.reduce((n, x) => n + x.start + x.end * 3 + x.text.length * 7, 0).toFixed(2) + '|' + (a.ok || []).length;
function assetIssues(a) { const r = issuesOf(a); return r ? r.gaps.length + r.bad.size : 0; }
function tlIssues() {
  if (issCache) return issCache;
  const out = [];
  for (const it of P.main) {
    if (it.type !== 'clip') continue;
    const a = asset(it.assetId), r = issuesOf(a); if (!r) continue;
    for (const g of r.gaps) if (g[1] > it.in && g[0] < it.out) out.push({ kind: 'gap', s: tlOf(it, Math.max(g[0], it.in)), e: tlOf(it, Math.min(g[1], it.out)), aid: a.id, key: 'g' + g[0].toFixed(1), iid: it.id, why: '這裡有人說話，但沒有字幕' });
    for (const x of a.subs) { const why = r.bad.get(x.id); if (why && x.end > it.in && x.start < it.out) out.push({ kind: 'sub', s: tlOf(it, Math.max(x.start, it.in)), e: tlOf(it, Math.min(x.end, it.out)), aid: a.id, key: x.id, sid: x.id, iid: it.id, why }); }
  }
  out.sort((p, q) => p.s - q.s);
  return (issCache = out);
}
let issCur = -1;
function renderChkBar() {
  const L = tlIssues(), bar = $('chkBar'); if (!bar) return;
  bar.hidden = !L.length; if (!L.length) return;
  const gaps = L.filter(x => x.kind === 'gap').length;
  $('chkText').innerHTML = '⚠ 有 <b>' + L.length + '</b> 個地方可能漏字或對不上（黃色標示）' + (issCur >= 0 && L[issCur] ? '<br><small>' + fmtShort(L[issCur].s) + '　' + esc(L[issCur].why) + '</small>' : '');
  $('chkFill').hidden = !gaps;
}
function gotoIssue(dir = 1) {
  const L = tlIssues(); if (!L.length) return;
  let k = dir > 0 ? L.findIndex(x => x.s > P.t + 0.05) : L.map(x => x.s < P.t - 0.05).lastIndexOf(true);
  if (k < 0) k = dir > 0 ? 0 : L.length - 1;
  issCur = k; const x = L[k]; if (playing) pause();
  setTime(Math.max(0, x.s - (x.kind === 'gap' ? 0.3 : 0)) + 0.001, true);
  if (x.kind === 'sub') { const list = tlSubs(), i = list.findIndex(s => s.sid === x.sid && s.iid === x.iid); select({ kind: 'sub', aid: x.aid, sid: x.sid, iid: x.iid }, true); renderInspector(); if (i >= 0) revealSubRow(i); }
  renderChkBar();
}
function issueOk() {
  const L = tlIssues(); let x = L[issCur];
  if (!x || !(P.t >= x.s - 0.4 && P.t <= x.e + 0.4)) x = L.find(y => P.t >= y.s - 0.4 && P.t <= y.e + 0.4);
  if (!x) return toast('先按「下一個」跳到要檢查的地方');
  const a = asset(x.aid); commit(); (a.ok = a.ok || []).push(x.key); changed(); toast('好，這裡不再標示');
  gotoIssue(1);
}
function markOk(aid, sid) { const a = asset(aid); if (a && a._iss && a._iss.bad.has(sid) && !(a.ok || []).includes(sid)) { (a.ok = a.ok || []).push(sid); issCache = null; } }
/* 檢查字幕：對齊聲音，有聲音卻沒字的地方可以重新辨識補上 */
async function checkSubs() {
  const as = P.assets.filter(a => a.subs && a.subs.length);
  if (!as.length) return toast('還沒有字幕可以檢查');
  const wait = as.filter(a => !a._env); if (wait.length) { ensureEnvAll(); return toast('聲音還在分析中，等素材的「分析聲音」跑完再按一次'); }
  commit();
  for (const a of as) alignSubs(a.subs, a._env, speechThr(a._env));
  changed();
  const n = tlIssues().length;
  toast('已把字幕時間對齊聲音' + (n ? '。有 ' + n + ' 個地方用黃色標出來，按「下一個」逐一看' : '，沒有發現漏字'), 5000);
  if (n) { switchTab('subs'); gotoIssue(1); }
}
/* 連續圈選：按住 Shift 點另一句 */
let rng = null; // { from: 'sid|iid', to: 'sid|iid' }
function rangeList() {
  if (!rng) return null;
  const list = tlSubs(), i = list.findIndex(x => x.sid + '|' + x.iid === rng.from), j = list.findIndex(x => x.sid + '|' + x.iid === rng.to);
  if (i < 0 || j < 0 || i === j) return null;
  return list.slice(Math.min(i, j), Math.max(i, j) + 1);
}
function setRange(to) {
  if (!sel || sel.kind !== 'sub') return false;
  rng = { from: sel.sid + '|' + sel.iid, to: to.sid + '|' + to.iid };
  const L = rangeList(); if (!L) { rng = null; markRange(); return false; }
  if (L.some(x => x.aid !== L[0].aid)) { rng = null; markRange(); toast('一次只能圈選同一支影片裡的句子'); return false; }
  markRange(); toast('已圈選 ' + L.length + ' 句，按右鍵或「🎧 重新辨識」一起重聽'); return true;
}
function markRange() {
  const L = rangeList(), keys = new Set((L || []).map(x => x.sid + '|' + x.iid));
  document.querySelectorAll('#subList li').forEach(li => li.classList.toggle('rng', keys.has(li.dataset.sid + '|' + li.dataset.iid)));
  trackSubs.querySelectorAll('.sb').forEach(el => { const s = tlSubs()[+el.dataset.k]; el.classList.toggle('rng', !!s && keys.has(s.sid + '|' + s.iid)); });
  if (L) $('subRowTools').hidden = false;
  const b = $('subRedo'); if (b) b.textContent = L ? '🎧 重新辨識（' + L.length + ' 句）' : '🎧 重新辨識';
  const m = document.querySelector('#sbMenu [data-a=redo] b'); if (m) m.textContent = L ? '重新辨識圈選的 ' + L.length + ' 句' : '重新辨識這句';
}
/* 重新辨識選取的這句（或圈選的好幾句）：只抽那段的聲音，結果給你看過再決定要不要換 */
let reCtrl = null;
async function reRecognizeRange(L) {
  const a = asset(L[0].aid); if (!a) return;
  const olds = L.map(x => a.subs.find(o => o.id === x.sid)).filter(Boolean);
  const s0 = Math.min(...olds.map(o => o.start)), e0 = Math.max(...olds.map(o => o.end));
  if (e0 - s0 > 300) return toast('一次最多圈選 5 分鐘內的句子');
  if (!files.has(a.id)) return toast('請先重新連結這支影片');
  if (store.get('engine', 'local') === 'api' && !$('apiKey').value.trim()) { toast('雲端辨識要先到「設定」填 API 金鑰'); switchTab('settings'); return; }
  reCtrl = new AbortController(); const t0 = Math.max(0, s0 - 0.3), t1 = e0 + 0.3;
  toast('重新聽這 ' + olds.length + ' 句中…', 120000);
  try {
    const { pcm, base } = await loadRange(files.get(a.id), t0, t1, reCtrl.signal);
    const [res] = await asrRedo(pcm, [[t0 - base, t1 - base]], asrCfg(), (p, k, n) => {}, reCtrl.signal, st => toast(st, 120000));
    const segs = (res || []).map(g => ({ start: g.start + base, end: g.end + base, text: dedupeLoops(g.text) })).filter(g => (g.start + g.end) / 2 >= s0 - 0.2 && (g.start + g.end) / 2 <= e0 + 0.2);
    const fresh = buildSubs(segs).map(x => ({ ...x, start: Math.max(s0 - 0.3, x.start), end: Math.min(e0 + 0.3, x.end) })).filter(x => x.end > x.start);
    if (!fresh.length) { toast('重新聽了還是辨識不出字，可能是音樂或雜音', 4000); return; }
    const cut = t => t.length > 160 ? t.slice(0, 160) + '…' : t;
    const ot = olds.map(o => o.text).join('／'), nt = fresh.map(o => o.text).join('／');
    if (ot === nt) { toast('重新辨識的結果跟現在一樣', 4000); return; }
    if (!await ask('原本（' + olds.length + ' 句）：\n' + cut(ot) + '\n\n重新辨識（' + fresh.length + ' 句）：\n' + cut(nt) + '\n\n要把這段換成新的嗎？（換了之後可以按復原）', '換成新的')) { toast('保留原本的字'); return; }
    commit();
    const ids = new Set(olds.map(o => o.id));
    a.subs = a.subs.filter(o => !ids.has(o.id)).concat(fresh).sort((p, q) => p.start - q.start);
    if (a._env) alignSubs(a.subs.filter(o => o.end > s0 - 2 && o.start < e0 + 2), a._env, speechThr(a._env));
    rng = null; sel = { kind: 'sub', aid: a.id, sid: fresh[0].id, iid: L[0].iid };
    subsCache = null; subRowsKey = ''; changed(); renderSubList(); markRange(); if (!playing) draw();
    toast('已換成新的辨識結果（' + fresh.length + ' 句）');
  } catch (e) { if (e.name !== 'AbortError') { console.error(e); toast('重新辨識失敗：' + e.message, 5000); } }
  finally { reCtrl = null; }
}
async function reRecognize() {
  if (asrRunning || fillCtrl || reCtrl) return toast('正在辨識其他地方，等它做完再試');
  const L = rangeList(); if (L) return reRecognizeRange(L);
  if (!sel || sel.kind !== 'sub') return toast('先點選一句字幕');
  const a = asset(sel.aid), o = a && a.subs.find(x => x.id === sel.sid); if (!o) return;
  if (!files.has(a.id)) return toast('請先重新連結這支影片');
  if (store.get('engine', 'local') === 'api' && !$('apiKey').value.trim()) { toast('雲端辨識要先到「設定」填 API 金鑰'); switchTab('settings'); return; }
  reCtrl = new AbortController(); const t0 = Math.max(0, o.start - 0.3), t1 = o.end + 0.3;
  toast('重新聽這句中…（第一次用本機辨識要先載入模型）', 60000);
  try {
    const { pcm, base } = await loadRange(files.get(a.id), t0, t1, reCtrl.signal);
    const [res] = await asrRedo(pcm, [[t0 - base, t1 - base]], asrCfg(), () => {}, reCtrl.signal, st => toast(st, 60000));
    const segs = (res || []).map(g => ({ start: g.start + base, end: g.end + base, text: dedupeLoops(g.text) }));
    const nt = buildSubs(segs).map(x => x.text).reduce((x, y) => x ? joinText(x, y) : y, '');
    if (!nt) { toast('重新聽了還是辨識不出字，可能是音樂或雜音', 4000); return; }
    if (nt === o.text) { toast('重新辨識的結果跟現在一樣：「' + nt + '」', 4000); return; }
    if (!await ask('原本：' + o.text + '\n重新辨識：' + nt + '\n\n要換成新的嗎？（換了之後可以按復原）', '換成新的')) { toast('保留原本的字'); return; }
    commit(); o.text = nt; (a.ok = a.ok || []).push(o.id); subsCache = null; subRowsKey = ''; changed(); renderSubList(); if (!playing) draw();
    toast('已換成新的辨識結果');
  } catch (e) { if (e.name !== 'AbortError') { console.error(e); toast('重新辨識失敗：' + e.message, 5000); } }
  finally { reCtrl = null; }
}
let fillCtrl = null;
async function fillGaps() {
  if (asrRunning) return toast('正在產生字幕，等它做完再補');
  if (fillCtrl) { fillCtrl.abort(); return; }
  const as = P.assets.filter(a => { const r = issuesOf(a); return r && r.gaps.length && files.has(a.id); });
  if (!as.length) return toast(P.assets.some(a => (issuesOf(a) || { gaps: [] }).gaps.length) ? '請先重新連結影片' : '沒有需要補的地方');
  if (store.get('engine', 'local') === 'api' && !$('apiKey').value.trim()) { toast('雲端辨識要先到「設定」填 API 金鑰'); switchTab('settings'); return; }
  fillCtrl = new AbortController(); $('chkFill').textContent = '停止'; let added = 0;
  const st = t => { $('chkText').textContent = t; };
  try {
    for (const a of as) {
      const gaps = issuesOf(a).gaps.slice(), ranges = redoRanges(gaps);
      const { pcm, env } = await loadPcm(files.get(a.id), t => st('「' + a.name + '」' + t), fillCtrl.signal);
      const res = await asrRedo(pcm, ranges, asrCfg(), (p, k, n) => st('「' + a.name + '」補漏字：重新聽 ' + k + '/' + n + ' 段'), fillCtrl.signal, st);
      const segs = [];
      ranges.forEach(([ra, rb], i) => (res[i] || []).forEach(g => { const m = (g.start + g.end) / 2; if (m >= ra + 0.25 && m <= rb - 0.25 || (res[i] || []).length === 1) segs.push({ ...g, text: dedupeLoops(g.text) }); }));
      const fresh = buildSubs(segs).filter(x => gaps.some(g => (x.start + x.end) / 2 >= g[0] - 0.3 && (x.start + x.end) / 2 <= g[1] + 0.3) && !a.subs.some(y => x.start < y.end - 0.1 && x.end > y.start + 0.1));
      if (!fresh.length) continue;
      commit(); a.subs.push(...fresh); a.subs.sort((p, q) => p.start - q.start); alignSubs(a.subs, a._env || env, speechThr(a._env || env)); added += fresh.length;
      changed();
    }
    toast(added ? '補上了 ' + added + ' 句，已用一般顏色顯示；沒補到的地方還是黃色，請手動聽一下' : '重新聽過，還是辨識不出字（可能是音樂或雜音），可以按「沒問題」略過', 6000);
  } catch (e) { if (e.name !== 'AbortError') { console.error(e); toast('補漏字失敗：' + e.message, 5000); } }
  fillCtrl = null; $('chkFill').textContent = '自動補上漏字'; renderChkBar();
}
// 只改文字、不動時間：讓匯入的 SRT 也能套用規則
function applyRulesToText(t, o) {
  let x = String(t);
  for (const r of o.rules.ops) x = r.re ? x.replace(r.re, r.to) : x.split(r.from).join(r.to);
  x = F.clean ? F.clean(x, o.fillers, o.rules.head) : x;
  return finishText(x).trim();
}
async function queueAsr(id) {
  const a = asset(id); if (!a || !files.has(id)) { toast('請先重新連結這支影片'); return; }
  if (a.raw.done) {
    if (!await ask('重新產生會取代這支影片現有的字幕（包含你手動改過的），確定嗎？')) return;
    a.raw = { segs: [], until: 0, done: false };
  }
  if (store.get('engine', 'local') === 'api' && !$('apiKey').value.trim()) { toast('雲端辨識要先到「設定」填 API 金鑰'); switchTab('settings'); return; }
  if (!asrQueue.includes(id) && asrRunning !== id) asrQueue.push(id);
  a._st = asrRunning ? '排隊中…' : '準備中…'; renderAssets();
  runAsr();
}
function stopAsr(id) {
  const i = asrQueue.indexOf(id); if (i >= 0) asrQueue.splice(i, 1);
  if (asrRunning === id && asrCtrl) asrCtrl.abort();
  const a = asset(id); if (a && i >= 0) { a._st = ''; a._p = null; } renderAssets();
}
async function runAsr() {
  if (asrRunning) return;
  let lock = null;
  try { lock = await navigator.wakeLock.request('screen'); } catch (e) {}
  while (asrQueue.length) {
    const id = asrQueue.shift(), a = asset(id); if (!a) continue;
    asrRunning = id; asrCtrl = new AbortController();
    try {
      const cfg = asrCfg(), R = await transcribe(files.get(id), cfg, a.raw.until, async (segs, until) => {
        a.raw.segs.push(...segs); a.raw.until = until; scheduleSave();
      }, (st, p) => { a._st = st; if (p != null) a._p = p; renderAssetsThrottled(); }, asrCtrl.signal);
      if (!a.env && R.env) { a._env = R.env; a.env = toB64(R.env); a._wave = waveformImage(R.env); }
      // 檢查：有聲音卻沒字、字太少的地方，重新辨識一次補上
      const thr = speechThr(R.env);
      let segs = a.raw.segs.map(g => ({ ...g, text: dedupeLoops(g.text) }));
      const iss = findIssues(segs, R.env, thr), ranges = redoRanges([...iss.gaps, ...iss.low.map(i => [segs[i].start, segs[i].end])]).slice(0, 200);
      let fixed = 0;
      if (ranges.length) {
        const res = await asrRedo(R.pcm, ranges, cfg, (p, k, n) => { a._st = '檢查漏字：重新聽 ' + k + '/' + n + ' 段'; a._p = 0.9 + p * 0.1; renderAssetsThrottled(); }, asrCtrl.signal, st => { a._st = st; renderAssetsThrottled(); });
        ({ segs, fixed } = mergeRedo(segs, ranges, res));
      }
      commit();
      a.raw.segs = segs; a.raw.done = true; a.subs = buildSubs(segs); alignSubs(a.subs, R.env, thr); a.ok = []; a._st = ''; a._p = null;
      const left = assetIssues(a);
      toast('「' + a.name + '」的字幕完成了，共 ' + a.subs.length + ' 句' + (fixed ? '，補回 ' + fixed + ' 段漏掉的字' : '') + (left ? '；還有 ' + left + ' 個地方用黃色標出來，請看一下' : ''), 6000);
      changed();
    } catch (e) {
      a._p = null;
      if (e.name === 'AbortError') a._st = '已停止' + (a.raw.until > 0 ? '，進度已保存' : '');
      else { console.error(e); a._st = '失敗：' + e.message + (a.raw.until > 0 ? '（進度已保存，可接續）' : ''); }
      renderAssets(); scheduleSave();
    }
  }
  asrRunning = null; asrCtrl = null;
  try { lock && lock.release(); } catch (e) {}
  renderAssets();
}
let raT = 0; function renderAssetsThrottled() { const n = performance.now(); if (n - raT > 300) { raT = n; renderAssets(); } }

/* =========================================================
   預覽播放
   ========================================================= */
const screen = $('screen'), sctx = screen.getContext('2d', { alpha: false });
const vids = new Map();   // 主軌：每個素材一個 <video>
const mvids = new Map();  // 背景音樂：每段音樂一個 <audio>
let playing = false, cur = null, clockBase = 0, preloaded = null;
function mediaEl(tag, f) {
  const v = document.createElement(tag); v.preload = 'auto'; v.playsInline = true; v.src = URL.createObjectURL(f); v.preservesPitch = true; return v;
}
function vidFor(aid) {
  const f = files.get(aid); if (!f) return null;
  let v = vids.get(aid);
  if (!v) {
    v = mediaEl('video', f);
    v.addEventListener('seeked', () => { if (!playing) draw(); });
    v.addEventListener('loadeddata', () => { if (!playing) seekPreview(); });
    vids.set(aid, v);
  }
  return v;
}
function musicEl(m) {
  const f = files.get(m.assetId); if (!f) return null;
  let e = mvids.get(m.id);
  if (!e) { e = mediaEl('audio', f); mvids.set(m.id, e); }
  return e;
}
/* 音量走 Web Audio，才能調到 100% 以上 */
let ac = null; const gains = new WeakMap();
function audioCtx() { if (!ac) { try { ac = new AudioContext(); } catch (e) {} } if (ac && ac.state === 'suspended') ac.resume().catch(() => {}); return ac; }
function setGain(v, val) {
  let g = gains.get(v);
  if (!g && ac && ac.state === 'running') { try { const src = ac.createMediaElementSource(v); g = ac.createGain(); src.connect(g).connect(ac.destination); gains.set(v, g); } catch (e) {} }
  if (g) g.gain.setTargetAtTime(Math.max(0, val), ac.currentTime, 0.03); else v.volume = clamp(val, 0, 1);
}
const fadeGain = (tl, dur, fi, fo) => Math.max(0, Math.min(1, fi > 0 ? tl / fi : 1, fo > 0 ? (dur - tl) / fo : 1));
const clipGain = (it, t) => it.muted ? 0 : (it.volume ?? 1) * fadeGain(t - it._s, itemDur(it), it.fadeIn || 0, it.fadeOut || 0);

/* 「有人說話」的曲線（0～1），背景音樂用它自動降低音量 */
let duckCache = null;
function duckCurve() {
  if (duckCache) return duckCache;
  const n = Math.ceil(total * ENV_RATE) + 1, raw = new Uint8Array(n), list = tlSubs();
  for (const it of P.main) {
    if (it.type !== 'clip' || it.muted || (it.volume ?? 1) === 0) continue;
    const a = asset(it.assetId), i0 = Math.floor(it._s * ENV_RATE), i1 = Math.min(n, Math.ceil((it._s + itemDur(it)) * ENV_RATE));
    if (envReady(a)) {
      if (a._thr == null) a._thr = autoThreshold(a._env, 0.5);
      for (let i = i0; i < i1; i++) { const si = Math.floor(srcAt(it, i / ENV_RATE) * ENV_RATE); if (a._env[si] >= a._thr) raw[i] = 1; }
    }
  }
  for (const s of list) { const a = asset(s.aid); if (envReady(a)) continue; for (let i = Math.floor(s.s * ENV_RATE); i < Math.min(n, Math.ceil(s.e * ENV_RATE)); i++) raw[i] = 1; }
  const out = new Float32Array(n), att = 1 - Math.exp(-1 / (ENV_RATE * 0.12)), rel = 1 - Math.exp(-1 / (ENV_RATE * 0.7));
  let v = 0;
  for (let i = 0; i < n; i++) { const tgt = (raw[i] || raw[i + 1] || raw[i + 2]) ? 1 : 0; v += (tgt - v) * (tgt > v ? att : rel); out[i] = v; }
  return (duckCache = { rate: ENV_RATE, data: out });
}
function duckAt(t) { const d = duckCurve().data, i = Math.floor(t * ENV_RATE); return d[clamp(i, 0, d.length - 1)] || 0; }
function musicGain(m, t) {
  const g = (m.volume ?? 0.5) * fadeGain(t - m.start, m.dur, m.fadeIn || 0, m.fadeOut || 0);
  return m.duck !== false ? g * (1 - (1 - (m.duckLevel ?? 0.25)) * duckAt(t)) : g;
}
function syncMusic(force) {
  const t = P.t;
  for (const m of P.music) {
    const e = musicEl(m); if (!e) continue;
    if (playing && t >= m.start && t < musicEnd(m)) {
      const len = Math.max(0.05, m.out - m.in), src = m.in + ((t - m.start) % len);
      if (e.paused || force || Math.abs(e.currentTime - src) > 0.3) { e.currentTime = src; if (e.paused) e.play().catch(() => {}); }
      setGain(e, musicGain(m, t));
    } else if (!e.paused) e.pause();
  }
  for (const [id, e] of mvids) if (!P.music.find(m => m.id === id)) { e.pause(); URL.revokeObjectURL(e.src); mvids.delete(id); }
}

function applyRatio() {
  const [w, h] = dims(); if (screen.width !== w || screen.height !== h) { screen.width = w; screen.height = h; }
  fitViewer();
}
let pvZoom = store.get('pvZoom', 'fit');
function fitViewer() {
  const st = document.querySelector('.stage'), vw = $('viewer');
  const [w, h] = dims();
  if (document.fullscreenElement === vw || vw.classList.contains('pseudofs')) { vw.style.width = ''; vw.style.height = ''; return; }
  const z = parseFloat(pvZoom);
  st.classList.toggle('zoomed', !!z && !matchMedia('(max-width:900px)').matches);
  if (z && !matchMedia('(max-width:900px)').matches) { // 固定比例：100% = 影片的一個像素對到螢幕的一個像素
    const k = z / (window.devicePixelRatio || 1);
    vw.style.aspectRatio = ''; vw.style.maxHeight = 'none'; vw.style.maxWidth = 'none'; vw.style.width = Math.round(w * k) + 'px'; vw.style.height = Math.round(h * k) + 'px'; return;
  }
  vw.style.maxHeight = ''; vw.style.maxWidth = '';
  if (matchMedia('(max-width:900px)').matches) { const mh = Math.round(innerHeight * 0.32), mw = (st.clientWidth || innerWidth) - 20, k = Math.min(mw / w, mh / h); vw.style.aspectRatio = ''; vw.style.maxHeight = ''; vw.style.width = Math.floor(w * k) + 'px'; vw.style.height = Math.floor(h * k) + 'px'; vw.style.margin = 'auto'; return; }
  const r = st.getBoundingClientRect(), aw = r.width - 24, ah = r.height - 24;
  const s = Math.min(aw / w, ah / h);
  vw.style.aspectRatio = ''; vw.style.width = Math.floor(w * s) + 'px'; vw.style.height = Math.floor(h * s) + 'px';
}
new ResizeObserver(fitViewer).observe(document.querySelector('.stage'));
$('pvZoom').value = pvZoom;
$('pvZoom').onchange = e => { pvZoom = e.target.value; store.set('pvZoom', pvZoom); fitViewer(); const st = document.querySelector('.stage'); requestAnimationFrame(() => { st.scrollLeft = (st.scrollWidth - st.clientWidth) / 2; st.scrollTop = (st.scrollHeight - st.clientHeight) / 2; }); };
// 全螢幕預覽
function toggleFull() {
  const vw = $('viewer');
  if (document.fullscreenElement || vw.classList.contains('pseudofs')) { if (document.fullscreenElement) document.exitFullscreen(); vw.classList.remove('pseudofs'); setTimeout(fitViewer, 50); return; }
  if (vw.requestFullscreen) vw.requestFullscreen().catch(() => { vw.classList.add('pseudofs'); fitViewer(); });
  else { vw.classList.add('pseudofs'); fitViewer(); if (!playing) draw(); } // iPhone Safari 不支援，就用整個視窗蓋住
}
$('pvFull').onclick = toggleFull; $('fsExit').onclick = toggleFull;
$('fsPlay').onclick = () => playing ? pause() : play();
document.addEventListener('fullscreenchange', () => { document.body.classList.toggle('pvfs', !!document.fullscreenElement); setTimeout(() => { fitViewer(); if (!playing) draw(); }, 50); });
$('viewer').addEventListener('dblclick', e => { if (!e.target.closest('.fsbar')) toggleFull(); });

const fontsWanted = new Set();
function needFont(css, text) {
  const k = css + '|' + text; if (fontsWanted.has(k)) return;
  fontsWanted.add(k);
  document.fonts.load(css, text || '字').then(() => { if (!playing) draw(); }).catch(() => {});
}
/* ---------- 轉場用的定格畫面（前一段最後一格、下一段第一格） ---------- */
const pvSinks = new Map(), stills = new Map();
function pvSink(aid) {
  let p = pvSinks.get(aid);
  if (!p && files.has(aid)) {
    p = (async () => {
      const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(files.get(aid)) });
      const vt = await input.getPrimaryVideoTrack(); if (!vt || !(await vt.canDecode())) return null;
      return { sink: new CanvasSink(vt, { width: Math.min(960, vt.displayWidth) }) };
    })().catch(() => null);
    pvSinks.set(aid, p);
  }
  return p;
}
const stillKey = (it, side) => side + '|' + P.ratio + '|' + JSON.stringify(it, (k, v) => k === '_s' ? undefined : v);
function getStill(it, side) {
  const key = stillKey(it, side), c = stills.get(key);
  if (c) return c === 'pending' ? null : c;
  if (stills.size > 120) stills.clear();
  const [W, H] = dims(), cw = Math.round(W / 2), ch = Math.round(H / 2), dur = itemDur(it), tl = side === 'first' ? 0 : dur;
  const mk = () => { const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch; const g = cv.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, cw, ch); return [cv, g]; };
  if (it.type === 'title') { const [cv, g] = mk(); drawTitle(g, it, cw, ch); stills.set(key, cv); return cv; }
  if (it.type === 'image') { const b = bitmapFor(it.assetId); if (b && b.img) { const [cv, g] = mk(); drawVisual(g, b.img, b.img.width, b.img.height, cw, ch, it, tl, dur); stills.set(key, cv); return cv; } return null; }
  const ps = pvSink(it.assetId); if (!ps) return null;
  stills.set(key, 'pending');
  ps.then(async r => {
    if (!r) { stills.delete(key); return; }
    const wc = await r.sink.getCanvas(side === 'first' ? it.in : Math.max(it.in, it.out - 0.05));
    const [cv, g] = mk(); if (wc) drawVisual(g, wc.canvas, wc.canvas.width, wc.canvas.height, cw, ch, it, tl, dur);
    stills.set(key, cv); if (!playing) draw();
  }).catch(() => stills.delete(key));
  return null;
}
function itemTrans(i) {
  const it = P.main[i]; if (!it || !it.trans || it.trans.type === 'none') return null;
  const prev = P.main[i - 1];
  const d = Math.min(it.trans.dur || 0.6, itemDur(it) * 0.9, prev ? itemDur(prev) * 0.9 : 1e9);
  return d > 0.04 ? { type: it.trans.type, d } : null;
}
let liveC = null, blackC = null;
function blackCanvas() { if (!blackC) { blackC = document.createElement('canvas'); blackC.width = blackC.height = 4; const g = blackC.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, 4, 4); } return blackC; }
function renderLive(g, it, W, H) {
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
  const tl = P.t - it._s, dur = itemDur(it);
  if (it.type === 'title') { needFont(fontCss(it.font, it.bold !== false, 40), it.text); drawTitle(g, it, W, H); return; }
  if (it.type === 'image') { const b = bitmapFor(it.assetId); if (b && b.img) drawVisual(g, b.img, b.img.width, b.img.height, W, H, it, tl, dur); else if (!files.has(it.assetId)) missingNote(g, W, H); return; }
  const v = vids.get(it.assetId);
  if (v && v.readyState >= 2 && v.videoWidth) drawVisual(g, v, v.videoWidth, v.videoHeight, W, H, it, tl, dur);
  else if (!files.has(it.assetId)) missingNote(g, W, H);
}
function missingNote(g, W, H) { g.fillStyle = '#a59a8a'; g.font = fontCss('Noto Sans TC', false, H * 0.04); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('檔案需要重新連結（看「素材」）', W / 2, H / 2); }
let logoImg = null, logoSrc = '';
function getLogoImg() {
  if (!P.logo || !P.logo.img) return null;
  if (logoSrc !== P.logo.img) { logoSrc = P.logo.img; logoImg = new Image(); logoImg.onload = () => { if (!playing) draw(); }; logoImg.src = P.logo.img; }
  return logoImg.complete && logoImg.naturalWidth ? logoImg : null;
}
let ovBoxes = [];
/** 把時間 t 的畫面畫到 g（W×H）。ui=true 時是預覽（會記錄疊字位置、畫選取框） */
function renderFrame(g, W, H, opt = {}) {
  const t = P.t, ui = !!opt.ui;
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
  const i = P.main.length ? itemAt(t) : -1, it = P.main[i];
  if (it) {
    const tl = t - it._s, dur = itemDur(it), tIn = itemTrans(i), tOut = itemTrans(i + 1);
    let done = false;
    if ((tIn && tl < tIn.d / 2) || (tOut && dur - tl < tOut.d / 2)) {
      if (!liveC) liveC = document.createElement('canvas');
      if (liveC.width !== W || liveC.height !== H) { liveC.width = W; liveC.height = H; }
      renderLive(liveC.getContext('2d'), it, W, H);
      if (tIn && tl < tIn.d / 2) { const A = i > 0 ? getStill(P.main[i - 1], 'last') : blackCanvas(); if (A) { compose(g, A, liveC, 0.5 + tl / tIn.d, tIn.type, W, H); done = true; } }
      else { const B = getStill(P.main[i + 1], 'first'); if (B) { compose(g, liveC, B, 0.5 - (dur - tl) / tOut.d, tOut.type, W, H); done = true; } }
      if (!done) { g.drawImage(liveC, 0, 0); done = true; }
    }
    if (!done) renderLive(g, it, W, H);
  }
  if (ui) ovBoxes = [];
  if (opt.overlays !== false) {
    for (const ov of P.overlays) {
      if (t < ov.start || t >= ov.start + ov.dur) continue;
      needFont(fontCss(ov.font || 'Noto Sans TC', ov.bold !== false, 40), ov.text);
      const bb = drawOverlay(g, ov, W, H, t - ov.start);
      if (ui) {
        ovBoxes.push([ov.id, bb]);
        if (sel && sel.kind === 'ov' && sel.id === ov.id && !playing) { g.save(); g.setLineDash([12, 8]); g.lineWidth = Math.max(2, W / 600); g.strokeStyle = '#f0a64a'; g.strokeRect(bb.x, bb.y, bb.w, bb.h); g.restore(); }
      }
    }
    const lg = getLogoImg(); if (lg) drawLogo(g, lg, P.logo, W, H);
  }
  if (P.endFade > 0 && t > total - P.endFade) { g.globalAlpha = clamp((t - (total - P.endFade)) / P.endFade, 0, 1); g.fillStyle = '#000'; g.fillRect(0, 0, W, H); g.globalAlpha = 1; }
  const list = tlSubs(), si = subAt(list, t);
  if (si >= 0 && opt.subs !== false) { needFont(fontCss(P.subStyle.font || 'Noto Sans TC', P.subStyle.bold !== false, 40), list[si].text); drawSubtitle(g, list[si].text, W, H, P.subStyle); }
  return si >= 0 ? list[si] : null;
}
function draw() {
  const [W, H] = dims();
  const cs = renderFrame(sctx, W, H, { ui: true });
  $('tcNow').textContent = fmtTC(P.t);
  if (document.body.classList.contains('pvfs') || $('viewer').classList.contains('pseudofs')) { $('fsTc').textContent = fmtTC(P.t) + ' / ' + fmtTC(total); $('fsPlay').textContent = playing ? '❚❚' : '▶'; }
  placePlayhead();
  highlightSub(cs);
  if (!$('coverDlg').open) return; drawCoverPreview();
}
/* 在預覽畫面上拖曳文字，調整位置 */
screen.addEventListener('pointerdown', e => {
  const [W, H] = dims(), r = screen.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * W, y = (e.clientY - r.top) / r.height * H;
  let hit = null;
  for (let k = ovBoxes.length - 1; k >= 0; k--) { const [id, b] = ovBoxes[k]; if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) { hit = P.overlays.find(o => o.id === id); break; } }
  if (!hit) return;
  e.preventDefault(); if (playing) pause();
  select({ kind: 'ov', id: hit.id }); beginEdit();
  const ox = hit.x, oy = hit.y, x0 = e.clientX, y0 = e.clientY;
  const mv = ev => { hit.x = clamp(ox + (ev.clientX - x0) / r.width, 0, 1); hit.y = clamp(oy + (ev.clientY - y0) / r.height, 0, 1); draw(); };
  const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); endEdit(); };
  window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
});
function seekPreview() {
  if (!P.main.length) { draw(); return; }
  const it = P.main[itemAt(P.t)];
  for (const [id, v] of vids) if (!it || it.assetId !== id) v.pause();
  if (it && it.type === 'clip') {
    const v = vidFor(it.assetId);
    if (v) { const target = clamp(srcAt(it, P.t), 0, (asset(it.assetId) || {}).duration || 1e9); if (Math.abs(v.currentTime - target) > 0.005) v.currentTime = target; }
  }
  draw();
}
function setTime(t, follow) { P.t = clamp(t, 0, total); if (playing) { startItem(itemAt(P.t)); syncMusic(true); } else seekPreview(); if (follow) followPlayhead(); }

function startItem(i) {
  const it = P.main[i]; if (!it) { pause(); return; }
  cur = { i, it }; preloaded = null;
  for (const [id, v] of vids) if (it.type !== 'clip' || id !== it.assetId) v.pause();
  if (it.type === 'image') bitmapFor(it.assetId);
  if (it.type === 'clip' && files.has(it.assetId)) {
    const v = vidFor(it.assetId); v.playbackRate = sp(it); v.currentTime = srcAt(it, P.t); setGain(v, clipGain(it, P.t)); v.play().catch(() => {}); cur.v = v;
  } else clockBase = performance.now() - (P.t - it._s) * 1000;
}
function play() {
  if (!P.main.length) return;
  audioCtx();
  if (P.t >= total - 0.02) P.t = 0;
  playing = true; $('playBtn').innerHTML = icon('pause'); $('playBtn').setAttribute('aria-label', '暫停');
  startItem(itemAt(P.t)); syncMusic(true); requestAnimationFrame(tick);
}
function pause() {
  playing = false; for (const v of vids.values()) v.pause(); for (const e of mvids.values()) e.pause();
  $('playBtn').innerHTML = icon('play'); $('playBtn').setAttribute('aria-label', '播放');
  scheduleSave(); renderSubList(true);
}
function tick() {
  if (!playing || !cur) return;
  const it = cur.it, end = it._s + itemDur(it);
  if (cur.v) { P.t = tlOf(it, cur.v.currentTime); if (cur.v.ended) P.t = end; setGain(cur.v, clipGain(it, P.t)); }
  else P.t = it._s + (performance.now() - clockBase) / 1000;
  // 先把下一段準備好，換段比較順
  const nx = P.main[cur.i + 1];
  if (nx && nx.type === 'clip' && end - P.t < 1.5 && preloaded !== nx.id && (nx.assetId !== it.assetId || it.type !== 'clip')) {
    const v = vidFor(nx.assetId); if (v) v.currentTime = nx.in; preloaded = nx.id;
  }
  if (nx && end - P.t < 3 && itemTrans(cur.i + 1)) { getStill(nx, 'first'); getStill(it, 'last'); }
  if (P.t >= end - 1 / 120) {
    if (!nx) { P.t = total; draw(); pause(); return; }
    P.t = nx._s; startItem(cur.i + 1);
  }
  syncMusic();
  draw(); followPlayhead();
  requestAnimationFrame(tick);
}
$('playBtn').onclick = () => playing ? pause() : play();
$('toStart').onclick = () => setTime(0, true);

/* =========================================================
   時間軸
   ========================================================= */
const scrollEl = $('tlScroll'), inner = $('tlInner'), trackMain = $('trackMain'), trackMusic = $('trackMusic'), trackOv = $('trackOv'), trackSubs = $('trackSubs'), ruler = $('ruler');
let px = 20; // 每秒幾像素
function minPx() { return Math.max(0.005, (scrollEl.clientWidth - 40) / Math.max(total, 10)); }
function zoomToPx(z) { const a = minPx(), b = 400; return a * Math.pow(b / a, z / 1000); }
function pxToZoom(p) { const a = minPx(), b = 400; return clamp(Math.log(p / a) / Math.log(b / a) * 1000, 0, 1000); }
function setZoom(z, anchorT) {
  const old = px; $('zoom').value = z; px = zoomToPx(+z);
  const at = anchorT != null ? anchorT : P.t, screenX = at * old - scrollEl.scrollLeft;
  renderTimeline(); scrollEl.scrollLeft = at * px - screenX;
}
$('zoom').oninput = e => setZoom(+e.target.value);
function autoZoom() { if (total > 0) setZoom(pxToZoom(Math.max(minPx(), Math.min(40, (scrollEl.clientWidth - 40) / total)))); }
$('fitBtn').onclick = () => { setZoom(0); scrollEl.scrollLeft = 0; };
scrollEl.addEventListener('wheel', e => {
  if (e.ctrlKey || e.metaKey) { e.preventDefault(); const r = scrollEl.getBoundingClientRect(), t = (e.clientX - r.left + scrollEl.scrollLeft) / px; setZoom(clamp(+$('zoom').value - e.deltaY * 1.5, 0, 1000), t); }
  else if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); scrollEl.scrollLeft += e.deltaY; }
}, { passive: false });
let scrollRaf = 0;
scrollEl.addEventListener('scroll', () => { if (!scrollRaf) scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; renderRuler(); renderSubBlocks(); }); });

function renderTimeline() {
  inner.style.width = Math.max(scrollEl.clientWidth, total * px + 240) + 'px';
  trackMain.textContent = '';
  for (const it of P.main) {
    const d = document.createElement('div');
    const a = it.type === 'clip' || it.type === 'image' ? asset(it.assetId) : null;
    d.className = 'item' + (it.type === 'title' ? ' title' : it.type === 'image' ? ' image' : '') + (sel && sel.kind === 'item' && sel.id === it.id ? ' sel' : '') + (a && !files.has(a.id) ? ' missing' : '');
    d.dataset.id = it.id;
    d.style.left = (it._s * px) + 'px'; d.style.width = Math.max(3, itemDur(it) * px) + 'px';
    if (a && files.has(a.id)) {
      const bg = [], sz = [], ps = [], rp = [];
      if (a._wave && !it.muted) { bg.push(`url('${a._wave}')`); sz.push(`${a.duration * px / sp(it)}px 45%`); ps.push(`${-it.in * px / sp(it)}px 100%`); rp.push('no-repeat'); }
      if (a.poster) { bg.push(`url('${a.poster}')`); sz.push('auto 100%'); ps.push('left top'); rp.push('repeat-x'); }
      d.style.backgroundImage = bg.join(','); d.style.backgroundSize = sz.join(','); d.style.backgroundPosition = ps.join(','); d.style.backgroundRepeat = rp.join(',');
    }
    const label = it.type === 'title' ? '文字頁：' + (it.text || '').split('\n')[0] : (a ? (it.type === 'image' ? '圖片：' : '') + a.name : '');
    const fx = it.type === 'clip' ? [sp(it) !== 1 ? sp(it) + 'x' : '', hasColor(it.color) ? '調色' : '', it.muted ? '靜音' : (it.volume ?? 1) !== 1 ? Math.round((it.volume ?? 1) * 100) + '%' : ''].filter(Boolean).join(' · ') : '';
    const idx = P.main.indexOf(it), hasTr = it.trans && it.trans.type !== 'none';
    const tr = idx > 0 ? `<button type="button" class="jn${hasTr ? ' on' : ''}" data-jn="${it.id}" title="${hasTr ? '轉場：' + esc((TRANSITIONS.find(t => t[0] === it.trans.type) || [, ''])[1]) + '（點一下修改）' : '在這裡加轉場'}">${hasTr ? trIcon(it.trans.type) : '<span>＋</span>'}</button>` : '';
    d.innerHTML = `<span class="h l"></span>${fx ? `<span class="fx">${fx}</span>` : ''}<span class="lbl">${esc(label)} · ${fmtShort(itemDur(it))}</span><span class="h r"></span>`;
    trackMain.append(d);
    if (tr) { const j = document.createElement('div'); j.innerHTML = tr; const jb = j.firstChild; jb.style.left = (it._s * px) + 'px'; trackMain.append(jb); }
  }
  trackMusic.textContent = '';
  for (const m of P.music) {
    const d = document.createElement('div'), a = asset(m.assetId);
    d.className = 'mitem' + (sel && sel.kind === 'music' && sel.id === m.id ? ' sel' : ''); d.dataset.id = m.id;
    d.style.left = m.start * px + 'px'; d.style.width = Math.max(3, m.dur * px) + 'px';
    if (a && a._wave) { d.style.backgroundImage = `url('${a._wave}')`; d.style.backgroundSize = `${(a.duration) * px}px 70%`; d.style.backgroundPosition = `${-m.in * px}px 100%`; d.style.backgroundRepeat = 'no-repeat'; }
    const loops = m.dur > m.out - m.in + 0.05;
    d.innerHTML = `<span class="h l"></span><span class="lbl">♪ ${esc(a ? a.name : '')}${loops ? '（重複播放）' : ''} · ${Math.round((m.volume ?? 0.5) * 100)}%${m.duck !== false ? ' · 說話時變小聲' : ''}</span><span class="h r"></span>`;
    trackMusic.append(d);
  }
  trackOv.textContent = '';
  for (const ov of P.overlays) {
    const d = document.createElement('div');
    d.className = 'mitem ov' + (sel && sel.kind === 'ov' && sel.id === ov.id ? ' sel' : ''); d.dataset.id = ov.id;
    d.style.left = ov.start * px + 'px'; d.style.width = Math.max(3, ov.dur * px) + 'px';
    d.innerHTML = `<span class="h l"></span><span class="lbl">T ${esc((ov.text || '').split('\n')[0])}</span><span class="h r"></span>`;
    trackOv.append(d);
  }
  renderRuler(); renderSubBlocks(); placePlayhead();
}
function renderRuler() {
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];
  const step = steps.find(s => s * px >= 80) || 7200, minor = steps.find(s => s * px >= 12 && step % s < 1e-6 && s < step);
  const a = scrollEl.scrollLeft / px, b = (scrollEl.scrollLeft + scrollEl.clientWidth) / px;
  let html = '';
  if (minor) for (let t = Math.floor(a / minor) * minor; t <= b; t += minor) if (Math.abs(t / step - Math.round(t / step)) > 1e-6) html += `<span class="tick minor" style="left:${t * px}px"></span>`;
  for (let t = Math.floor(a / step) * step; t <= b; t += step) html += `<span class="tick" style="left:${t * px}px">${fmtShort(Math.round(t * 10) / 10)}</span>`;
  for (const m of tlMarkers()) if (m.t >= a - 2 && m.t <= b) html += `<div class="mk${sel && sel.kind === 'mk' && sel.id === m.id ? ' sel' : ''}" data-id="${m.id}" style="left:${m.t * px}px" title="${esc(m.name)}"><span>${esc(m.name)}</span></div>`;
  ruler.innerHTML = html;
}
function renderSubBlocks() {
  const list = tlSubs(), a = scrollEl.scrollLeft / px - 5, b = (scrollEl.scrollLeft + scrollEl.clientWidth) / px + 5;
  let html = '', count = 0;
  const iss = tlIssues(), bad = new Map(iss.filter(x => x.kind === 'sub').map(x => [x.sid + '|' + x.iid, x.why]));
  for (const g of iss) if (g.kind === 'gap' && g.e >= a && g.s <= b) html += `<div class="sgap" style="left:${g.s * px}px;width:${Math.max(3, (g.e - g.s) * px)}px" title="${g.why}"></div>`;
  for (let k = 0; k < list.length; k++) {
    const s = list[k]; if (s.e < a || s.s > b) continue;
    if (++count > 600) break;
    const w = (s.e - s.s) * px, why = bad.get(s.sid + '|' + s.iid);
    html += `<div class="sb${sel && sel.kind === 'sub' && sel.sid === s.sid && sel.iid === s.iid ? ' sel' : ''}${why ? ' warn' : ''}" data-k="${k}" style="left:${s.s * px}px;width:${Math.max(2, w - 1)}px" title="${why ? '⚠ ' + why + '：' : ''}${esc(s.text)}">${w > 14 ? '<span class="h l"></span>' : ''}${w > 24 ? `<span class="tx">${esc(s.text)}</span>` : ''}${w > 14 ? '<span class="h r"></span>' : ''}</div>`;
  }
  trackSubs.innerHTML = html;
  renderChkBar(); if (rng) markRange();
}
function placePlayhead() { $('playhead').style.left = (P.t * px) + 'px'; }
function followPlayhead() {
  const x = P.t * px, l = scrollEl.scrollLeft, w = scrollEl.clientWidth;
  if (x < l || x > l + w - 30) scrollEl.scrollLeft = x - (playing ? 40 : w / 2);
}
const xToT = clientX => { const r = scrollEl.getBoundingClientRect(); return clamp((clientX - r.left + scrollEl.scrollLeft) / px, 0, total); };

// 拖曳播放頭
function scrubStart(e) {
  e.preventDefault(); const wasPlaying = playing; if (playing) pause();
  setTime(xToT(e.clientX));
  const mv = ev => setTime(xToT(ev.clientX)), up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); if (wasPlaying) play(); };
  window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
}
ruler.addEventListener('pointerdown', e => {
  const mk = e.target.closest('.mk');
  if (mk) { e.preventDefault(); const m = tlMarkers().find(x => x.id === mk.dataset.id); select({ kind: 'mk', id: mk.dataset.id }); if (m) setTime(m.t); return; }
  scrubStart(e);
});
// 把轉場從屬性區拖到時間軸的接點上
function nearestJunction(e) {
  const r = trackMain.getBoundingClientRect(), x = e.clientX - r.left; let best = -1, bd = 1e9;
  for (let i = 1; i < P.main.length; i++) { const d = Math.abs(P.main[i]._s * px - x); if (d < bd) { bd = d; best = i; } }
  return bd < 60 ? best : -1;
}
trackMain.addEventListener('dragover', e => {
  if (!e.dataTransfer.types.includes('application/x-qcut-trans')) return;
  const i = nearestJunction(e);
  trackMain.querySelectorAll('.jn.hot').forEach(x => x.classList.remove('hot'));
  if (i < 0) return;
  e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy';
  const j = trackMain.querySelector(`.jn[data-jn="${P.main[i].id}"]`); if (j) j.classList.add('hot');
});
trackMain.addEventListener('dragleave', e => { if (!trackMain.contains(e.relatedTarget)) trackMain.querySelectorAll('.jn.hot').forEach(x => x.classList.remove('hot')); });
trackMain.addEventListener('drop', e => {
  const k = e.dataTransfer.getData('application/x-qcut-trans'); if (!k) return;
  e.preventDefault(); e.stopPropagation(); document.body.classList.remove('trdrag');
  const i = nearestJunction(e); if (i < 0) return toast('請拖到兩段影片中間的接點上');
  const it = P.main[i]; commit(); it.trans = { type: k, dur: (it.trans && it.trans.dur) || 0.6 };
  inspTab = 'trans'; select({ kind: 'item', id: it.id }, true); renderInspector.force = true; changed();
  setTime(Math.max(0, it._s - 0.4));
  toast('已加上「' + (TRANSITIONS.find(t => t[0] === k) || [, ''])[1] + '」轉場');
});
trackMain.addEventListener('pointerdown', e => {
  const jn = e.target.closest('.jn');
  if (jn) { e.preventDefault(); e.stopPropagation(); if (playing) pause(); inspTab = 'trans'; if (matchMedia('(max-width:900px)').matches) switchTab('props'); select({ kind: 'item', id: jn.dataset.jn }, true); renderInspector.force = true; renderInspector(); return; }
  const el = e.target.closest('.item');
  if (!el) { select(null); scrubStart(e); return; }
  const it = P.main.find(x => x.id === el.dataset.id); if (!it) return;
  if (e.target.classList.contains('h')) return trimStart(e, it, e.target.classList.contains('l') ? 'l' : 'r');
  dragStart(e, it, el);
});
function freeTrack(trackEl, cls, list, kind) {
  trackEl.addEventListener('pointerdown', e => {
    const el = e.target.closest('.' + cls);
    if (!el) { select(null); scrubStart(e); return; }
    const m = list().find(x => x.id === el.dataset.id); if (!m) return;
    e.preventDefault(); if (playing) pause();
    const side = e.target.classList.contains('h') ? (e.target.classList.contains('l') ? 'l' : 'r') : null;
    const x0 = e.clientX, t0 = xToT(e.clientX), o = { ...m }; let moved = false;
    select({ kind, id: m.id }, true); renderInspector(); beginEdit();
    const hasIn = 'in' in m;
    const mv = ev => {
      const d = (ev.clientX - x0) / px; if (!moved && Math.abs(ev.clientX - x0) < 4) return; moved = true;
      if (side === 'l') { const dd = clamp(d, -(hasIn ? Math.min(o.start, o.in) : o.start), o.dur - 0.3); m.start = o.start + dd; if (hasIn) m.in = o.in + dd; m.dur = o.dur - dd; }
      else if (side === 'r') m.dur = Math.max(0.3, o.dur + d);
      else m.start = Math.max(0, o.start + d);
      renderTimeline(); if (kind === 'ov') { P.t = side === 'r' ? m.start + m.dur - 0.01 : m.start + 0.01; seekPreview(); }
    };
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); endEdit(); if (!moved) setTime(t0); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  });
}
freeTrack(trackMusic, 'mitem', () => P.music, 'music');
freeTrack(trackOv, 'mitem', () => P.overlays, 'ov');
/* ---------- 時間軸上的字幕塊：拖曳移動、拉邊調長短、複製貼上 ---------- */
function subCtx(k) { // 找出這句字幕的原始資料、所在片段、前後句
  const s = tlSubs()[k]; if (!s) return null;
  const a = asset(s.aid), it = P.main.find(x => x.id === s.iid); if (!a || !it) return null;
  const list = a.subs.slice().sort((x, y) => x.start - y.start), i = list.findIndex(x => x.id === s.sid);
  return { s, a, it, o: list[i], prev: list[i - 1], next: list[i + 1] };
}
// 點時間軸、預覽畫面時，先讓字幕文字框放開游標，這樣按空白鍵才會播放，不會變成打空格
['timeline', 'viewer'].forEach(id => $(id).addEventListener('pointerdown', e => {
  const ae = document.activeElement;
  if (ae && ae !== document.body && ae.matches('input:not([type=range]):not([type=checkbox]),textarea') && !e.target.closest('input,textarea,select')) ae.blur();
}, true));
trackSubs.addEventListener('pointerdown', e => {
  if (e.button === 2) return;
  const el = e.target.closest('.sb');
  if (!el) { select(null); scrubStart(e); return; }
  const k = +el.dataset.k, C = subCtx(k); if (!C) return;
  e.preventDefault(); e.stopPropagation(); if (playing) pause();
  if (e.shiftKey && sel && sel.kind === 'sub') { setRange(C.s); return; }
  const side = e.target.classList.contains('h') ? (e.target.classList.contains('l') ? 'l' : 'r') : 'm';
  select({ kind: 'sub', aid: C.s.aid, sid: C.s.sid, iid: C.s.iid }, true); renderInspector(); markSubRows();
  const x0 = e.clientX, o0 = { start: C.o.start, end: C.o.end }, sp0 = sp(C.it), len = o0.end - o0.start;
  const lo = Math.max(C.prev ? C.prev.end : 0, C.it.in), hi = Math.min(C.next ? C.next.start : C.a.duration, C.it.out);
  let moved = false;
  const mv = ev => {
    const dx = ev.clientX - x0; if (!moved && Math.abs(dx) < 3) return;
    if (!moved) { moved = true; beginEdit(); document.body.classList.add('sbdrag'); }
    let d = dx / px * sp0;
    // 靠近播放頭時吸過去，比較好對齊
    const snap = (src) => { const t = tlOf(C.it, src); return Math.abs(t - P.t) * px < 7 ? srcAt(C.it, P.t) : src; };
    if (side === 'm') { let ns = clamp(o0.start + d, lo, hi - len); const sn = snap(ns); if (sn !== ns && sn >= lo && sn + len <= hi) ns = sn; else { const se = snap(ns + len); if (se !== ns + len && se - len >= lo && se <= hi) ns = se - len; } C.o.start = ns; C.o.end = ns + len; }
    else if (side === 'l') C.o.start = clamp(snap(o0.start + d), lo, C.o.end - 0.1);
    else C.o.end = clamp(snap(o0.end + d), C.o.start + 0.1, hi);
    subsCache = null; renderSubBlocks(); if (!playing) { P.t = tlOf(C.it, side === 'r' ? C.o.end - 0.001 : C.o.start + 0.001); seekPreview(); placePlayhead(); }
  };
  const up = () => {
    window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); document.body.classList.remove('sbdrag');
    if (moved) { endEdit(); subRowsKey = ''; renderSubList(); renderInspector.force = true; renderInspector(); }
    else { const t = xToT(e.clientX); setTime(t > C.s.s && t < C.s.e ? t : C.s.s + 0.001); revealSubRow(k); }
  };
  window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
});
// 點字幕塊：文字區跳到那一行並標示出來
function revealSubRow(k) {
  if (document.querySelector('[data-pane=subs]').hidden) switchTab('subs');
  renderSubBlocks(); markSubRows();
  const li = document.querySelector(`#subList li[data-k="${k}"]`); if (!li) return;
  let sc = li.parentElement; while (sc && sc !== document.body) { const o = getComputedStyle(sc).overflowY; if ((o === 'auto' || o === 'scroll') && sc.scrollHeight > sc.clientHeight) break; sc = sc.parentElement; }
  if (sc && sc !== document.body) { const r = li.getBoundingClientRect(), cr = sc.getBoundingClientRect(); sc.scrollTop += (r.top - cr.top) - (sc.clientHeight / 2 - r.height / 2); }
  li.classList.remove('flash'); void li.offsetWidth; li.classList.add('flash');
}
trackSubs.addEventListener('dblclick', e => { // 點兩下：到字幕清單直接改字
  const el = e.target.closest('.sb'); if (!el) return;
  switchTab('subs'); const li = document.querySelector(`#subList li[data-k="${el.dataset.k}"]`);
  if (li) { li.scrollIntoView({ block: 'center' }); li.querySelector('textarea').focus(); }
});
// 右鍵選單
let subClip = null;
function copySub() { if (!sel || sel.kind !== 'sub') return toast('先點選一句字幕'); const a = asset(sel.aid), o = a && a.subs.find(x => x.id === sel.sid); if (!o) return; subClip = { text: o.text, len: o.end - o.start }; toast('已複製這句字幕，到想放的位置按 Ctrl＋V（或右鍵 → 貼上）'); }
function pasteSubAt(t) {
  if (!subClip) return toast('還沒有複製字幕');
  const i = itemAt(t), it = P.main[i]; if (!it || it.type !== 'clip') return toast('播放頭要在影片片段上才能貼字幕');
  const a = asset(it.assetId); if (!a.subs) a.subs = [];
  let st = srcAt(it, t), en = Math.min(st + subClip.len, it.out, a.duration);
  const nx = a.subs.filter(x => x.start >= st - 0.001).sort((x, y) => x.start - y.start)[0]; if (nx && nx.start < en) en = nx.start;
  if (a.subs.some(x => x.start < st && x.end > st)) return toast('這裡已經有字幕了，換個空的位置貼');
  if (en - st < 0.1) return toast('這裡空間太小，放不下');
  commit(); const ns = { id: uid(), start: st, end: en, text: subClip.text }; a.subs.push(ns); a.subs.sort((x, y) => x.start - y.start);
  if (!a.raw || !a.raw.done) a.raw = { ...(a.raw || { segs: [] }), done: true, until: a.raw ? a.raw.until : 0 };
  sel = { kind: 'sub', aid: a.id, sid: ns.id, iid: it.id }; subsCache = null; subRowsKey = ''; changed(); toast('已貼上');
}
function dupSub() { // 複製一份放在這句後面
  if (!sel || sel.kind !== 'sub') return toast('先點選一句字幕');
  const k = tlSubs().findIndex(x => x.sid === sel.sid && x.iid === sel.iid), C = subCtx(k); if (!C) return;
  const len = C.o.end - C.o.start, room = (C.next ? C.next.start : Math.min(C.it.out, C.a.duration)) - C.o.end;
  if (room < 0.15) return toast('後面沒有空位，先把下一句往後移一點');
  commit(); const ns = { id: uid(), start: C.o.end, end: C.o.end + Math.min(len, room), text: C.o.text }; C.a.subs.push(ns); C.a.subs.sort((x, y) => x.start - y.start);
  sel = { kind: 'sub', aid: C.a.id, sid: ns.id, iid: C.it.id }; subsCache = null; subRowsKey = ''; changed(); toast('已複製一份放在後面');
}
trackSubs.addEventListener('contextmenu', e => {
  e.preventDefault(); const el = e.target.closest('.sb'), t = xToT(e.clientX);
  if (el) { const s = tlSubs()[+el.dataset.k]; if (s && rng && !(rangeList() || []).some(x => x.sid === s.sid && x.iid === s.iid)) { rng = null; markRange(); } if (s) { sel = { kind: 'sub', aid: s.aid, sid: s.sid, iid: s.iid }; renderSubBlocks(); renderInspector.force = true; renderInspector(); } }
  const m = $('sbMenu'); m.dataset.t = t;
  m.querySelectorAll('[data-need=sel]').forEach(b => b.disabled = !el); m.querySelector('[data-a=paste]').disabled = !subClip;
  m.hidden = false; const r = m.getBoundingClientRect();
  m.style.left = Math.min(e.clientX, innerWidth - r.width - 8) + 'px'; m.style.top = Math.max(8, Math.min(e.clientY, innerHeight - r.height - 8)) + 'px';
});
$('sbMenu').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || b.disabled) return; const t = +$('sbMenu').dataset.t; $('sbMenu').hidden = true;
  ({ copy: copySub, paste: () => pasteSubAt(t), dup: dupSub, redo: reRecognize, split: () => { const list = tlSubs(), k = sel ? list.findIndex(x => x.sid === sel.sid && x.iid === sel.iid) : -1, s = list[k]; if (!s) return; const tt = t > s.s + 0.05 && t < s.e - 0.05 ? t : (s.s + s.e) / 2; setTime(tt, true); splitSubAtTime(k, tt); }, edit: () => { switchTab('subs'); const s = sel && tlSubs().findIndex(x => x.sid === sel.sid && x.iid === sel.iid); const li = document.querySelector(`#subList li[data-k="${s}"]`); if (li) { li.scrollIntoView({ block: 'center' }); li.querySelector('textarea').focus(); } }, del: deleteSel })[b.dataset.a]();
});
document.addEventListener('pointerdown', e => { if (!$('sbMenu').hidden && !$('sbMenu').contains(e.target)) $('sbMenu').hidden = true; });

function trimStart(e, it, side) {
  e.preventDefault(); e.stopPropagation(); if (playing) pause();
  select({ kind: 'item', id: it.id }, true); beginEdit();
  const x0 = e.clientX, o = { in: it.in, out: it.out, dur: it.dur }, a = it.type === 'clip' ? asset(it.assetId) : null;
  const mv = ev => {
    let d = (ev.clientX - x0) / px;
    if (it.type === 'clip') {
      const ds = d * sp(it);
      if (side === 'l') it.in = clamp(o.in + ds, 0, it.out - 0.1); else it.out = clamp(o.out + ds, it.in + 0.1, a.duration);
    } else {
      it.dur = Math.max(0.3, side === 'l' ? o.dur - d : o.dur + d);
    }
    subsCache = null; mkCache = null; total = layout(); renderTimeline();
    P.t = side === 'l' ? it._s : it._s + itemDur(it) - 0.001; seekPreview();
    $('tcTotal').textContent = fmtTC(total);
  };
  const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); endEdit(); };
  window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
}
function dragStart(e, it, el) {
  e.preventDefault(); const x0 = e.clientX, t0 = xToT(e.clientX); let moving = false, mark = null, target = -1;
  const from = P.main.indexOf(it);
  const mv = ev => {
    const dx = ev.clientX - x0;
    if (!moving && Math.abs(dx) < 6) return;
    if (!moving) { moving = true; if (playing) pause(); el.classList.add('dragging'); mark = document.createElement('div'); mark.className = 'drop-mark'; trackMain.append(mark); }
    el.style.transform = `translateX(${dx}px)`;
    const tx = xToT(ev.clientX); target = P.main.length;
    for (let i = 0; i < P.main.length; i++) { const o = P.main[i]; if (tx < o._s + itemDur(o) / 2) { target = i; break; } }
    const ref = P.main[target]; mark.style.left = ((ref ? ref._s : total) * px - 1) + 'px';
  };
  const up = () => {
    window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up);
    if (!moving) { select({ kind: 'item', id: it.id }); setTime(t0); return; }
    let to = target > from ? target - 1 : target;
    if (to !== from && to >= 0) { commit(); P.main.splice(from, 1); P.main.splice(to, 0, it); }
    select({ kind: 'item', id: it.id }, true); changed();
  };
  window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
}

/* =========================================================
   剪接動作
   ========================================================= */
function rawSplit(t) {
  if (!P.main.length) return false;
  const i = itemAt(t), it = P.main[i], off = t - it._s, d = itemDur(it);
  if (off < 0.02 || off > d - 0.02) return false;
  const b = JSON.parse(JSON.stringify(it)); b.id = uid();
  b.trans = null;
  if (it.type === 'clip') { it.out = it.in + off * sp(it); b.in = it.out; b.fadeIn = 0; it.fadeOut = 0; } else { it.dur = off; b.dur = d - off; }
  P.main.splice(i + 1, 0, b); total = layout(); return true;
}
/** 刪掉時間軸上的幾段範圍（[[開始, 結束], ...]），後面自動往前接 */
function cutRanges(ranges) {
  const rs = ranges.map(r => [...r]).sort((a, b) => a[0] - b[0]), merged = [];
  for (const r of rs) { if (merged.length && r[0] - merged[merged.length - 1][1] < 0.3) merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], r[1]); else merged.push(r); }
  let removed = 0;
  for (let k = merged.length - 1; k >= 0; k--) {
    const [a, b] = merged[k];
    rawSplit(b); rawSplit(a);
    P.main = P.main.filter(it => { const s0 = it._s, s1 = it._s + itemDur(it); const inside = s0 >= a - 0.03 && s1 <= b + 0.03; if (inside) removed += s1 - s0; return !inside; });
    total = layout();
  }
  return removed;
}
function splitAt(t, quiet) {
  if (!P.main.length) return false;
  const i = itemAt(t), it = P.main[i], off = t - it._s, d = itemDur(it);
  if (off < 0.05 || off > d - 0.05) { if (!quiet) toast('播放頭太靠近片段邊緣，不用切'); return false; }
  commit();
  const b = JSON.parse(JSON.stringify(it)); b.id = uid(); b.trans = null;
  if (it.type === 'clip') { it.out = it.in + off * sp(it); b.in = it.out; } else { it.dur = off; b.dur = d - off; }
  P.main.splice(i + 1, 0, b);
  if (!quiet) { select({ kind: 'item', id: b.id }, true); changed(); toast('已切成兩段'); }
  return true;
}
function deleteSel() {
  if (!sel) { toast('先點選要刪除的片段或字幕'); return; }
  if (sel.kind === 'item') {
    const i = P.main.findIndex(x => x.id === sel.id); if (i < 0) return;
    commit(); const it = P.main.splice(i, 1)[0];
    sel = null; if (P.t > it._s) P.t = it._s; changed(); toast('已刪除，後面的片段自動往前接');
  } else if (sel.kind === 'mk') {
    commit(); P.markers = P.markers.filter(m => m.id !== sel.id); sel = null; changed(); toast('已刪除章節標記');
  } else if (sel.kind === 'ov') {
    commit(); P.overlays = P.overlays.filter(m => m.id !== sel.id); sel = null; changed(); toast('已刪除疊字');
  } else if (sel.kind === 'music') {
    commit(); P.music = P.music.filter(m => m.id !== sel.id); sel = null; changed(); toast('已刪除背景音樂');
  } else if (sel.kind === 'sub') {
    const a = asset(sel.aid); if (!a) return;
    commit(); a.subs = a.subs.filter(s => s.id !== sel.sid); sel = null; changed(); toast('已刪除這句字幕');
  }
}
function addTitle() {
  if (playing) pause();
  commit();
  let idx = P.main.length;
  if (P.main.length && P.t < total - 0.05) {
    const i = itemAt(P.t), it = P.main[i], off = P.t - it._s;
    if (off >= 0.05 && off <= itemDur(it) - 0.05) {
      const b = JSON.parse(JSON.stringify(it)); b.id = uid(); b.trans = null;
      if (it.type === 'clip') { it.out = it.in + off * sp(it); b.in = it.out; } else { it.dur = off; b.dur -= off; }
      P.main.splice(i + 1, 0, b); idx = i + 1;
    } else idx = off < 0.05 ? i : i + 1;
  }
  const t = { id: uid(), type: 'title', dur: 3, text: P.main.length ? '章節標題' : '影片標題', font: 'Noto Sans TC', bold: true, size: 9, color: '#ffffff', bg: '#1f1b16' };
  P.main.splice(idx, 0, t);
  total = layout(); P.t = t._s + 0.001;
  select({ kind: 'item', id: t.id }, true); changed();
  if (matchMedia('(max-width:900px)').matches) switchTab('props');
  setTimeout(() => { const ta = document.querySelector('#inspector textarea, [data-pane=props] textarea'); if (ta && !matchMedia('(max-width:900px)').matches) { ta.focus(); ta.select(); } }, 50);
}
$('splitBtn').onclick = () => { if (playing) pause(); cutAtPlayhead(); };
// 選到字幕塊時，「切割」是把這句字幕在播放頭分成兩句；否則切影片
function cutAtPlayhead() {
  if (sel && sel.kind === 'sub') {
    const list = tlSubs(), k = list.findIndex(x => x.sid === sel.sid && x.iid === sel.iid), s = list[k];
    if (s && P.t > s.s + 0.05 && P.t < s.e - 0.05) return splitSubAtTime(k, P.t);
    if (s) return toast('播放頭要在這句字幕中間，才能把它切成兩句');
  }
  splitAt(P.t);
}
function splitSubAtTime(k, t) {
  const C = subCtx(k); if (!C) return;
  const txt = C.o.text, n = [...txt].length, chars = [...txt];
  if (n < 2) return toast('這句只有一個字，沒辦法分開');
  let pos = Math.round(n * clamp((t - C.s.s) / (C.s.e - C.s.s), 0, 1));
  // 往附近的標點或空白靠，斷在比較自然的地方
  for (let d = 0; d <= 3; d++) { if (/[，、。！？,.!? ]/.test(chars[pos + d - 1] || '')) { pos = pos + d; break; } if (/[，、。！？,.!? ]/.test(chars[pos - d - 1] || '')) { pos = pos - d; break; } }
  pos = clamp(pos, 1, n - 1);
  const a = chars.slice(0, pos).join('').replace(/[，、\s]+$/, ''), b = chars.slice(pos).join('').replace(/^[，、\s]+/, '');
  commit();
  const cut = srcAt(C.it, t), nu = { id: uid(), start: cut, end: C.o.end, text: b || a };
  C.o.end = cut; C.o.text = a || b; C.a.subs.push(nu); C.a.subs.sort((x, y) => x.start - y.start);
  sel = { kind: 'sub', aid: C.a.id, sid: nu.id, iid: C.it.id }; subsCache = null; subRowsKey = ''; changed();
  toast('已在播放頭把字幕切成兩句，文字依位置分好了，可以再調整');
}

/* ---------- 自動剪停頓 ---------- */
let silIds = null;
function silPlan() {
  const sens = +$('silSens').value, gap = +$('silGap').value, pad = +$('silPad').value;
  const plan = []; let cut = 0, pieces = 0;
  for (const it of P.main) {
    if (it.type !== 'clip' || it.muted || (silIds && !silIds.includes(it.id))) continue;
    const a = asset(it.assetId); if (!envReady(a)) continue;
    const thr = autoThreshold(a._env, sens), keep = speechRanges(a._env, it.in, it.out, thr, gap, pad);
    if (!keep.length) continue;
    const kept = keep.reduce((x, [p, q]) => x + q - p, 0), lost = (it.out - it.in - kept) / sp(it);
    if (lost < 0.2) continue;
    plan.push([it.id, keep]); cut += lost; pieces += Math.max(0, keep.length - 1) + (keep[0][0] > it.in + 0.05 ? 1 : 0) + (keep[keep.length - 1][1] < it.out - 0.05 ? 1 : 0);
  }
  return { plan, cut, pieces };
}
function updateSil() {
  $('silSensV').textContent = Math.round(+$('silSens').value * 100) + '%';
  $('silGapV').textContent = (+$('silGap').value).toFixed(1) + ' 秒';
  $('silPadV').textContent = (+$('silPad').value).toFixed(2) + ' 秒';
  const { cut, pieces } = silPlan();
  $('silInfo').textContent = pieces ? `會剪掉 ${pieces} 段停頓，共省下 ${fmtDur(cut)}（剩 ${fmtDur(total - cut)}）` : '沒有找到要剪的停頓，可以把「要剪多少」往右調。';
  $('silGo').disabled = !pieces;
}
function openSilence(ids) {
  if (playing) pause();
  const clips = P.main.filter(it => it.type === 'clip' && (!ids || ids.includes(it.id)));
  const ready = clips.filter(it => envReady(asset(it.assetId)));
  if (!clips.length) return toast('時間軸上沒有影片');
  if (!ready.length) return toast('聲音還在分析中，請等「素材」裡的分析完成');
  silIds = ids;
  $('silScope').textContent = (ids ? '只處理選取的這段影片。' : '處理時間軸上全部的影片。') + (ready.length < clips.length ? '（有 ' + (clips.length - ready.length) + ' 段的聲音還在分析，先跳過）' : '');
  for (const id of ['silSens', 'silGap', 'silPad']) { const v = store.get(id, null); if (v != null) $(id).value = v; }
  updateSil(); $('silDlg').showModal();
}
['silSens', 'silGap', 'silPad'].forEach(id => $(id).addEventListener('input', () => { store.set(id, $(id).value); updateSil(); }));
$('silNo').onclick = () => $('silDlg').close();
$('silGo').onclick = () => {
  const { plan, cut } = silPlan(); if (!plan.length) return;
  commit();
  for (const [id, keep] of plan) {
    const i = P.main.findIndex(x => x.id === id); if (i < 0) continue;
    const it = P.main[i];
    const parts = keep.map(([p, q], k) => ({ ...JSON.parse(JSON.stringify(it)), id: k ? uid() : it.id, trans: k ? null : it.trans, in: p, out: q, fadeIn: k === 0 ? it.fadeIn || 0 : 0, fadeOut: k === keep.length - 1 ? it.fadeOut || 0 : 0 }));
    P.main.splice(i, 1, ...parts);
  }
  $('silDlg').close(); sel = null; changed(); autoZoom();
  toast('已剪掉停頓，省下 ' + fmtDur(cut));
};
$('silBtn').onclick = () => openSilence(null);
$('delBtn').onclick = deleteSel;
$('addTitleBtn').onclick = addTitle;
$('addOvBtn').onclick = () => addOverlay();
/* 下拉選單 */
function menu(btnId, menuId) {
  const b = $(btnId), m = $(menuId);
  const close = () => { m.hidden = true; b.setAttribute('aria-expanded', 'false'); };
  b.onclick = e => { e.stopPropagation(); const open = m.hidden; document.querySelectorAll('.menu').forEach(x => x.hidden = true); m.hidden = !open; b.setAttribute('aria-expanded', open); if (open) { if (playing) pause(); const f = m.querySelector('button'); f && f.focus(); } };
  m.addEventListener('click', close);
  document.addEventListener('click', e => { if (!m.hidden && !m.contains(e.target) && e.target !== b) close(); });
  m.addEventListener('keydown', e => {
    const items = [...m.querySelectorAll('button')], i = items.indexOf(document.activeElement);
    if (e.key === 'Escape') { close(); b.focus(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
  });
}
menu('outMenuBtn', 'outMenu'); menu('addMenuBtn', 'addMenu');
$('outMenuBtn').addEventListener('click', () => { $('backupWhen').textContent = P.lastBackup ? '上次下載：' + fmtWhen(P.lastBackup) + '・換電腦也能接著剪' : '還沒下載過・存下進度，換電腦也能接著剪'; });
$('srtMenuBtn').onclick = () => $('subSrt').click();
$('backupBtn').onclick = () => exportProjectFile();
$('addSubBtn').onclick = () => { switchTab('subs'); $('subAdd').click(); };
$('addMediaBtn').onclick = () => { switchTab('media'); pickFiles(); };
$('undoBtn').onclick = undo; $('redoBtn').onclick = redo;

/* =========================================================
   選取 + 屬性面板
   ========================================================= */
let sel = null;
function select(s, silent) {
  const changedSel = JSON.stringify(s) !== JSON.stringify(sel);
  sel = s; if (changedSel && rng) { rng = null; setTimeout(markRange, 0); }
  // 換選別的東西時，就算文字框還在打字中也要換成新的屬性面板
  if (changedSel) { const ae = document.activeElement; if (ae && ae.matches && ae.matches('input,textarea') && inspectorHost().contains(ae)) ae.blur(); renderInspector.force = true; }
  if (!silent) { renderTimeline(); renderInspector(); renderSubList(true); }
}
function inspectorHost() { return matchMedia('(max-width:900px)').matches ? document.querySelector('[data-pane=props]') : $('inspector'); }
function renderInspector() {
  // 重畫屬性面板時，記住捲到哪裡，不要每按一下就跳回最上面
  const host0 = inspectorHost(), key = (sel ? sel.kind + ':' + sel.id : '') + '|' + inspTab;
  const scs = []; for (let el = host0; el && el !== document.body; el = el.parentElement) { const o = getComputedStyle(el).overflowY; if ((o === 'auto' || o === 'scroll') && el.scrollTop > 0) scs.push([el, el.scrollTop]); }
  const insp = host0.querySelector('.insp'); if (insp) for (const el of insp.querySelectorAll('*')) { if (el.scrollTop > 0) { const o = getComputedStyle(el).overflowY; if (o === 'auto' || o === 'scroll') scs.push([el.className, el.scrollTop]); } }
  const same = renderInspector.key === key; renderInspector.key = key;
  _renderInspector();
  if (same && scs.length) { const fix = () => { for (const [el, t] of scs) { const e = typeof el === 'string' ? host0.querySelector('.' + el.split(' ')[0]) : el; if (e) e.scrollTop = t; } }; fix(); requestAnimationFrame(fix); }
}
function _renderInspector() {
  const host = inspectorHost(), other = host.id === 'inspector' ? document.querySelector('[data-pane=props]') : $('inspector');
  other.textContent = '';
  if (host.contains(document.activeElement) && document.activeElement.matches('input,textarea') && !renderInspector.force) return;
  renderInspector.force = false;
  host.textContent = '';
  const box = document.createElement('div'); box.className = 'insp'; host.append(box);
  const it = sel && sel.kind === 'item' ? P.main.find(x => x.id === sel.id) : null;
  if (it && it.type === 'clip') return clipInspector(box, it);
  if (it && it.type === 'image') return tabbed(box, `<h2>照片</h2><p class="sub">${esc((asset(it.assetId) || {}).name || '')}</p>`, [['basic', '基本', b => imageInspector(b, it)], ['color', '調色', b => colorPanel(b, it)], ['frame', '畫面', b => appendFrame(b, it)], ['trans', '轉場', b => appendTrans(b, it)]]);
  if (it && it.type === 'title') return tabbed(box, '', [['basic', '文字頁', b => titleInspector(b, it)], ['trans', '轉場', b => appendTrans(b, it)]]);
  const ov = sel && sel.kind === 'ov' ? P.overlays.find(x => x.id === sel.id) : null;
  if (ov) return ovInspector(box, ov);
  const mk = sel && sel.kind === 'mk' ? P.markers.find(x => x.id === sel.id) : null;
  if (mk) return markerInspector(box, mk);
  if (sel && sel.kind === 'sub') return subInspector(box);
  const m = sel && sel.kind === 'music' ? P.music.find(x => x.id === sel.id) : null;
  if (m) return musicInspector(box, m);
  projectInspector(box);
}
function projectInspector(box) {
  box.innerHTML = `<h2>專案設定</h2><p class="sub">點時間軸上的片段，可以在這裡調整它。</p>
    <div class="subtabs" data-local="pj"><button data-s="a">畫面</button><button data-s="b">Logo・結尾</button><button data-s="c">專案</button><button data-s="d">快捷鍵</button></div>
    <div class="sp" data-sub="a"><label style="margin-top:0">畫面比例</label><div class="seg" style="grid-template-columns:1.4fr repeat(4,1fr)" id="ratioSeg">
    ${['orig', ...Object.keys(RATIOS)].map(r => `<button data-r="${r}" aria-pressed="${P.ratio === r}">${ratioLabel(r)}</button>`).join('')}</div>
    <p class="hint">原比例：跟影片一樣（${origSize().join('×')}）· 16:9 橫式（YouTube）· 9:16 直式（限動、Reels、Shorts）· 1:1 方形 · 4:5 IG 貼文</p>
    <dl class="kv"><dt>總長度</dt><dd>${fmtDur(total)}</dd><dt>片段數</dt><dd>${P.main.length}</dd><dt>字幕</dt><dd>${tlSubs().length} 句</dd></dl>
    <h3>直式橫式互轉</h3><p class="hint">改了畫面比例後，選一種方式讓舊影片配合新比例：</p>
    <div class="row wrap"><button class="btn sm" id="allBlur">全部用模糊背景填滿</button><button class="btn sm" id="allCover">全部裁切填滿</button><button class="btn sm" id="allContain">全部完整顯示</button></div></div>
    <div class="sp" data-sub="b"><h3 style="margin-top:2px">Logo 浮水印</h3>
    ${P.logo ? `<div class="row"><img src="${P.logo.img}" id="lgThumb" alt="Logo" class="lgthumb"><button class="btn sm danger" id="lgDel">移除 Logo</button></div>
      ${P.logo.raw ? `<div class="keybox">
        <label class="chk"><input type="checkbox" id="kOn" ${P.logo.key && P.logo.key.on ? 'checked' : ''}> <b>藍幕去背</b>（把背景顏色挖掉）</label>
        ${P.logo.key && P.logo.key.on ? `<div class="keyrow"><span>要挖掉的顏色</span><span class="swatch" style="background:${P.logo.key.color || P.logo.keyed || '#3d4af5'}"></span><button class="btn sm" id="kPick">在原圖上點一下選顏色</button><button class="btn sm" id="kAuto">自動</button></div>
        <div class="keypick" id="kPickBox" hidden><p class="hint" style="margin:0 0 4px">點原圖上的背景（例如藍色的地方）</p><canvas id="kRaw"></canvas></div>
        ${slHtml('kTol', '去背強度', 0, 100, 1, P.logo.key.tol ?? 20)}${slHtml('kSoft', '邊緣柔和', 0, 100, 1, P.logo.key.soft ?? 100)}${slHtml('kSpill', '去殘色', 0, 100, 1, P.logo.key.spill ?? 70)}` : ''}
      </div>` : ''}
      <label>位置</label><div class="chips" id="lgPos">${(P.logo.rect ? [['orig', '照原圖位置'], ...LOGO_POS] : LOGO_POS).map(([k, n]) => `<button class="chip" data-k="${k}" aria-pressed="${P.logo.pos === k}">${n}</button>`).join('')}</div>
      ${slHtml('lgS', '大小', 4, 40, 0.5, P.logo.size || 12)}${slHtml('lgO', '透明度', 10, 100, 1, Math.round((P.logo.opacity ?? 0.85) * 100))}` : ''}
    <button class="btn sm" id="lgUp">${P.logo ? '換一張 Logo' : '上傳 Logo 圖片'}</button><p class="hint">整支影片都會顯示。透明背景的 PNG 最好；藍底、綠底、白底這類單色背景會自動藍幕去背，也可以在上面手動調整。</p>
    <h3>結尾</h3>${slHtml('endF', '淡出到黑（秒）', 0, 5, 0.5, P.endFade || 0)}</div>
    <div class="sp" data-sub="c"><div class="row wrap"><button class="btn sm" id="pjOpen">我的專案…</button><button class="btn sm" id="pjExp">下載剪接進度檔</button></div>
    <p class="hint">${P.lastBackup ? '上次下載進度檔：' + fmtWhen(P.lastBackup) : '這個專案還沒下載過進度檔。'}<br>要換電腦接著剪：下載進度檔（.qcut），在另一台電腦的「我的專案」按「打開剪接進度檔」，再重新選一次影片檔。</p></div>
    <div class="sp" data-sub="d"><p class="hint" style="line-height:1.9">空白鍵 播放／暫停<br>S 在播放頭切割<br>Delete 刪除選取<br>← → 移動一格（加 Shift 移動 1 秒）<br>Ctrl+Z 復原 · Ctrl+Shift+Z 重做<br>T 文字頁 · X 疊字 · M 章節標記<br>Ctrl+滾輪 縮放時間軸</p></div>`;
  localSub(box, 'pj');
  const fitAll = f => { commit(); for (const x of P.main) if (x.type === 'clip' || x.type === 'image') x.tf = { ...(x.tf || {}), fit: f }; changed(); toast('已套用到全部影片和圖片'); };
  box.querySelector('#allBlur').onclick = () => fitAll('blur'); box.querySelector('#allCover').onclick = () => fitAll('cover'); box.querySelector('#allContain').onclick = () => fitAll('contain');
  box.querySelector('#lgUp').onclick = () => { const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*'; inp.onchange = () => inp.files[0] && setLogoFromFile(inp.files[0]); inp.click(); };
  if (P.logo) {
    box.querySelector('#lgDel').onclick = () => { commit(); P.logo = null; renderInspector.force = true; changed(); };
    box.querySelectorAll('#lgPos button').forEach(b => b.onclick = () => { commit(); P.logo.pos = b.dataset.k; renderInspector.force = true; changed(); });
    bindRange(box.querySelector('#lgS'), v => P.logo.size = v, false, box.querySelector('#lgSV'), v => (+v).toFixed(1) + '%');
    bindRange(box.querySelector('#lgO'), v => P.logo.opacity = v / 100, false, box.querySelector('#lgOV'), pct);
    if (P.logo.raw) {
      const K = () => (P.logo.key = P.logo.key || { on: true, tol: 20, soft: 100, spill: 70 });
      box.querySelector('#kOn').onchange = e => { commit(); K().on = e.target.checked; rekeyLogo().then(() => { renderInspector.force = true; renderInspector(); }); };
      let q = 0; const live = () => { clearTimeout(q); q = setTimeout(rekeyLogo, 60); };
      if (box.querySelector('#kTol')) {
        bindRange(box.querySelector('#kTol'), v => { K().tol = v; live(); }, false, box.querySelector('#kTolV'), v => Math.round(v));
        bindRange(box.querySelector('#kSoft'), v => { K().soft = v; live(); }, false, box.querySelector('#kSoftV'), v => Math.round(v));
        bindRange(box.querySelector('#kSpill'), v => { K().spill = v; live(); }, false, box.querySelector('#kSpillV'), v => Math.round(v));
        box.querySelector('#kAuto').onclick = () => { commit(); K().color = null; rekeyLogo().then(() => { K().color = P.logo.keyed; renderInspector.force = true; renderInspector(); }); };
        box.querySelector('#kPick').onclick = async () => {
          const pb = box.querySelector('#kPickBox'); pb.hidden = !pb.hidden; if (pb.hidden) return;
          const raw = await rawCanvasOf(P.logo), cv = box.querySelector('#kRaw'), sc = Math.min(1, 300 / raw.width); cv.width = Math.round(raw.width * sc); cv.height = Math.round(raw.height * sc);
          const g = cv.getContext('2d', { willReadFrequently: true }); g.drawImage(raw, 0, 0, cv.width, cv.height);
          cv.onclick = e => { const r = cv.getBoundingClientRect(), x = Math.round((e.clientX - r.left) / r.width * cv.width), y = Math.round((e.clientY - r.top) / r.height * cv.height); const p = g.getImageData(Math.min(cv.width - 1, x), Math.min(cv.height - 1, y), 1, 1).data; commit(); K().color = '#' + [p[0], p[1], p[2]].map(v => v.toString(16).padStart(2, '0')).join(''); rekeyLogo().then(() => { renderInspector.force = true; renderInspector(); toast('已改成挖掉這個顏色'); }); };
        };
      }
    }
  }
  bindRange(box.querySelector('#endF'), v => P.endFade = v, false, box.querySelector('#endFV'), v => (+v).toFixed(1) + ' 秒');
  box.querySelectorAll('#ratioSeg button').forEach(b => b.onclick = () => { commit(); P.ratio = b.dataset.r; applyRatio(); changed(); });
  box.querySelector('#pjOpen').onclick = openProjects;
  box.querySelector('#pjExp').onclick = () => exportProjectFile();
}
function bindRange(el, apply, relayout, label, fmt) {
  const show = () => { if (label) label.textContent = fmt ? fmt(+el.value) : el.value; };
  el.addEventListener('pointerdown', beginEdit); el.addEventListener('keydown', beginEdit);
  el.addEventListener('input', () => {
    apply(+el.value); show();
    subsCache = null; duckCache = null;
    if (relayout) { total = layout(); P.t = clamp(P.t, 0, total); $('tcTotal').textContent = fmtTC(total); }
    renderTimeline(); if (!playing) seekPreview(); scheduleSave();
  });
  el.addEventListener('change', () => { endEdit(); renderInspector.force = true; renderInspector(); });
  show();
}
const pct = v => Math.round(v) + '%', signed = v => (v > 0 ? '+' : '') + Math.round(v);
/* ---------- 屬性面板分頁 ---------- */
let inspTab = 'basic';
/* 轉場小圖示：A＝前一段（深色）、B＝下一段（亮色） */
const TR_ICON = {
  none: '<rect x="3" y="4" width="34" height="20" rx="3" fill="none" stroke="currentColor" stroke-width="1.6" opacity=".5"/><path d="M11 21L29 7" stroke="currentColor" stroke-width="1.8" opacity=".6"/>',
  dissolve: '<defs><linearGradient id="tgD" x1="0" x2="1"><stop offset="0" stop-color="#5b5248"/><stop offset="1" stop-color="#e9a54a"/></linearGradient></defs><rect x="3" y="4" width="34" height="20" rx="3" fill="url(#tgD)"/>',
  black: '<rect x="3" y="4" width="10" height="20" rx="2" fill="#5b5248"/><rect x="15" y="4" width="10" height="20" rx="2" fill="#000" stroke="#777" stroke-width=".8"/><rect x="27" y="4" width="10" height="20" rx="2" fill="#e9a54a"/>',
  white: '<rect x="3" y="4" width="10" height="20" rx="2" fill="#5b5248"/><rect x="15" y="4" width="10" height="20" rx="2" fill="#fff"/><rect x="27" y="4" width="10" height="20" rx="2" fill="#e9a54a"/>',
  blur: '<defs><filter id="tgB"><feGaussianBlur stdDeviation="1.6"/></filter><linearGradient id="tgB2" x1="0" x2="1"><stop offset="0" stop-color="#5b5248"/><stop offset="1" stop-color="#e9a54a"/></linearGradient></defs><rect x="5" y="6" width="30" height="16" rx="3" fill="url(#tgB2)" filter="url(#tgB)"/>',
  push: '<rect x="1" y="4" width="16" height="20" rx="2" fill="#5b5248"/><rect x="17" y="4" width="22" height="20" rx="2" fill="#e9a54a"/><path d="M33 14H23m4-4l-4 4 4 4" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  pushright: '<rect x="23" y="4" width="16" height="20" rx="2" fill="#5b5248"/><rect x="1" y="4" width="22" height="20" rx="2" fill="#e9a54a"/><path d="M7 14h10m-4-4l4 4-4 4" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  slideup: '<rect x="3" y="1" width="34" height="12" rx="2" fill="#5b5248"/><rect x="3" y="13" width="34" height="14" rx="2" fill="#e9a54a"/><path d="M20 24v-8m-4 4l4-4 4 4" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  pushdown: '<rect x="3" y="15" width="34" height="12" rx="2" fill="#5b5248"/><rect x="3" y="1" width="34" height="14" rx="2" fill="#e9a54a"/><path d="M20 4v8m-4-4l4 4 4-4" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  coverleft: '<rect x="3" y="4" width="34" height="20" rx="3" fill="#5b5248"/><rect x="17" y="4" width="20" height="20" rx="2" fill="#e9a54a" stroke="#fff" stroke-width=".8"/><path d="M31 14h-9m4-4l-4 4 4 4" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  coverright: '<rect x="3" y="4" width="34" height="20" rx="3" fill="#5b5248"/><rect x="3" y="4" width="20" height="20" rx="2" fill="#e9a54a" stroke="#fff" stroke-width=".8"/><path d="M9 14h9m-4-4l4 4-4 4" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  wipe: '<rect x="3" y="4" width="34" height="20" rx="3" fill="#5b5248"/><rect x="3" y="4" width="18" height="20" rx="3" fill="#e9a54a"/><path d="M21 3v22" stroke="#fff" stroke-width="1.6"/><path d="M25 14h7m-3-3l3 3-3 3" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  wipeleft: '<rect x="3" y="4" width="34" height="20" rx="3" fill="#5b5248"/><rect x="19" y="4" width="18" height="20" rx="3" fill="#e9a54a"/><path d="M19 3v22" stroke="#fff" stroke-width="1.6"/><path d="M15 14H8m3-3l-3 3 3 3" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  wipeup: '<rect x="3" y="4" width="34" height="20" rx="3" fill="#5b5248"/><rect x="3" y="14" width="34" height="10" rx="3" fill="#e9a54a"/><path d="M2 14h36" stroke="#fff" stroke-width="1.6"/><path d="M20 11V6m-3 3l3-3 3 3" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  wipedown: '<rect x="3" y="4" width="34" height="20" rx="3" fill="#5b5248"/><rect x="3" y="4" width="34" height="10" rx="3" fill="#e9a54a"/><path d="M2 14h36" stroke="#fff" stroke-width="1.6"/><path d="M20 17v5m-3-3l3 3 3-3" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  zoom: '<rect x="3" y="4" width="34" height="20" rx="3" fill="#5b5248"/><rect x="12" y="9" width="16" height="10" rx="2" fill="#e9a54a"/><path d="M8 8l3 3M32 8l-3 3M8 20l3-3M32 20l-3-3" stroke="#fff" stroke-width="1.4"/>',
  zoomout: '<rect x="3" y="4" width="34" height="20" rx="3" fill="#e9a54a"/><rect x="12" y="9" width="16" height="10" rx="2" fill="#5b5248" opacity=".85"/><path d="M11 11L7 7M29 11l4-4M11 17l-4 4M29 17l4 4" stroke="#fff" stroke-width="1.4"/>',
  zoomblur: '<rect x="3" y="4" width="34" height="20" rx="3" fill="#e9a54a"/><g stroke="#fff" stroke-width="1.2" opacity=".9"><path d="M20 14L5 6M20 14l15-8M20 14L5 22M20 14l15 8M20 14H3M20 14h17"/></g><rect x="15" y="11" width="10" height="6" rx="1" fill="#5b5248"/>',
  spin: '<rect x="3" y="4" width="34" height="20" rx="3" fill="#5b5248"/><rect x="12" y="8" width="16" height="12" rx="2" fill="#e9a54a" transform="rotate(-20 20 14)"/><path d="M30 6a10 10 0 0 1 3 7m0 0l-3-2m3 2l2-3" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  circle: '<rect x="3" y="4" width="34" height="20" rx="3" fill="#5b5248"/><circle cx="20" cy="14" r="8" fill="#e9a54a"/><path d="M30 14h4M6 14h4" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  circleclose: '<rect x="3" y="4" width="34" height="20" rx="3" fill="#e9a54a"/><circle cx="20" cy="14" r="7" fill="#5b5248"/><path d="M33 14h-4M7 14h4" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  diamond: '<rect x="3" y="4" width="34" height="20" rx="3" fill="#5b5248"/><path d="M20 5l10 9-10 9-10-9z" fill="#e9a54a"/>',
  clock: '<rect x="3" y="4" width="34" height="20" rx="3" fill="#5b5248"/><path d="M20 14V4.5A9.5 9.5 0 0 1 29.2 16.5z" fill="#e9a54a"/><path d="M20 14V4.5M20 14l9 2.5" stroke="#fff" stroke-width="1.3"/>',
  barn: '<rect x="3" y="4" width="34" height="20" rx="3" fill="#5b5248"/><rect x="13" y="4" width="14" height="20" rx="0" fill="#e9a54a"/><path d="M10 14H5m2-2l-2 2 2 2M30 14h5m-2-2l2 2-2 2" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  barnv: '<rect x="3" y="4" width="34" height="20" rx="3" fill="#5b5248"/><rect x="3" y="10" width="34" height="8" rx="0" fill="#e9a54a"/><path d="M20 8V4.5m-2 2l2-2 2 2M20 20v3.5m-2-2l2 2 2-2" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  blinds: '<rect x="3" y="4" width="34" height="20" rx="3" fill="#5b5248"/><rect x="3" y="5" width="34" height="2.2" rx="0" fill="#e9a54a"/><rect x="3" y="9" width="34" height="2.2" rx="0" fill="#e9a54a"/><rect x="3" y="13" width="34" height="2.2" rx="0" fill="#e9a54a"/><rect x="3" y="17" width="34" height="2.2" rx="0" fill="#e9a54a"/><rect x="3" y="21" width="34" height="2.2" rx="0" fill="#e9a54a"/>',
  checker: '<rect x="3" y="4" width="34" height="20" rx="3" fill="#5b5248"/><rect x="3.0" y="4.0" width="8.5" height="6.67" rx="0" fill="#e9a54a"/><rect x="3.0" y="17.34" width="8.5" height="6.67" rx="0" fill="#e9a54a"/><rect x="11.5" y="10.67" width="8.5" height="6.67" rx="0" fill="#e9a54a"/><rect x="20.0" y="4.0" width="8.5" height="6.67" rx="0" fill="#e9a54a"/><rect x="20.0" y="17.34" width="8.5" height="6.67" rx="0" fill="#e9a54a"/><rect x="28.5" y="10.67" width="8.5" height="6.67" rx="0" fill="#e9a54a"/>',
};
const trIcon = (k, cls = '') => `<svg class="tri ${cls}" viewBox="0 0 40 28" aria-hidden="true">${TR_ICON[k] || TR_ICON.none}</svg>`;
function tabbed(box, head, tabs) {
  box.insertAdjacentHTML('beforeend', head);
  const cur = tabs.find(t => t[0] === inspTab) || tabs[0];
  const bar = document.createElement('div'); bar.className = 'itabs'; bar.setAttribute('role', 'tablist');
  bar.innerHTML = tabs.map(([k, n]) => `<button role="tab" data-k="${k}" aria-selected="${k === cur[0]}">${n}</button>`).join('');
  const body = document.createElement('div'); body.className = 'itab-body';
  box.append(bar, body);
  bar.querySelectorAll('button').forEach(b => b.onclick = () => { inspTab = b.dataset.k; renderInspector.force = true; renderInspector(); });
  cur[2](body);
}
/* ---------- 我的預設（存在這台電腦，所有專案都能用） ---------- */
const myGet = cat => { try { return JSON.parse(localStorage.getItem('vedit.my.' + cat) || '[]'); } catch (e) { return []; } };
const mySet = (cat, list) => { try { localStorage.setItem('vedit.my.' + cat, JSON.stringify(list)); } catch (e) {} };
// 我的預設：記得最後用的是哪一組，改了數值可以直接「存回原本名字」或「另存新名字」
const myLast = {};
const myNorm = o => JSON.stringify(Object.entries(o || {}).filter(([, v]) => v !== 0 && v !== null && v !== undefined && v !== false && v !== '').sort(([a], [b]) => a < b ? -1 : 1));
function myPresets(root, cat, label, getData, apply, describe) {
  const list = myGet(cat), cur = myNorm(getData());
  const lastI = list.findIndex(x => x.name === myLast[cat]), last = lastI >= 0 ? list[lastI] : null;
  const dirty = last && myNorm(last.data) !== cur;
  const d = document.createElement('div');
  d.innerHTML = `<label>我的${label}</label><div class="chips my">${list.map((p, k) => `<span class="chip mine${myNorm(p.data) === cur ? ' on' : ''}" title="${esc(describe ? describe(p.data) : '')}"><button type="button" data-k="${k}">${esc(p.name)}</button><button type="button" class="x" data-ren="${k}" aria-label="幫「${esc(p.name)}」改名" title="改名">✎</button><button type="button" class="x" data-del="${k}" aria-label="刪除「${esc(p.name)}」" title="刪除">×</button></span>`).join('')}<button type="button" class="chip add">＋ ${list.length ? '另存新的' : '把目前的存成我的' + label}</button></div>
    ${last ? `<div class="mydirty"${dirty ? '' : ' hidden'}><span>你改過「${esc(last.name)}」的數值</span><button type="button" class="btn sm primary" data-upd>存回「${esc(last.name)}」</button><button type="button" class="btn sm" data-new>另存新名字</button></div>` : ''}`;
  root.append(d); hscroll(d.querySelector('.chips'));
  const saveAs = async (def) => {
    const name = await askText('幫這組' + label + '取個名字（用一樣的名字會覆蓋）', def); if (!name) return;
    const i = list.findIndex(x => x.name === name), rec = { name, data: JSON.parse(JSON.stringify(getData() || {})) };
    if (i >= 0) { if (!await ask('已經有「' + name + '」了，要用目前的數值覆蓋它嗎？', '覆蓋')) return; list[i] = rec; } else list.push(rec);
    myLast[cat] = name; mySet(cat, list); renderInspector.force = true; renderInspector(); toast('已存成「' + name + '」');
  };
  d.querySelectorAll('button[data-k]').forEach(b => b.onclick = () => { const p = list[+b.dataset.k]; commit(); apply(JSON.parse(JSON.stringify(p.data))); myLast[cat] = p.name; renderInspector.force = true; changed(); toast('已套用「' + p.name + '」'); });
  d.querySelectorAll('button[data-del]').forEach(b => b.onclick = async () => { const p = list[+b.dataset.del]; if (!await ask('刪除我的' + label + '「' + p.name + '」？', '刪除')) return; list.splice(+b.dataset.del, 1); if (myLast[cat] === p.name) delete myLast[cat]; mySet(cat, list); renderInspector.force = true; renderInspector(); });
  d.querySelectorAll('button[data-ren]').forEach(b => b.onclick = async () => {
    const p = list[+b.dataset.ren], name = await askText('幫「' + p.name + '」取新名字', p.name); if (!name || name === p.name) return;
    if (myLast[cat] === p.name) myLast[cat] = name; p.name = name; mySet(cat, list); renderInspector.force = true; renderInspector(); toast('已改名為「' + name + '」');
  });
  d.querySelector('.add').onclick = () => saveAs('我的' + label + ' ' + (list.length + 1));
  if (last) {
    // 拉滑桿時即時判斷有沒有改過，不用等畫面重畫
    const box = d.querySelector('.mydirty'); let q = 0;
    const check = () => { q = 0; const on = myNorm(last.data) !== myNorm(getData()); box.hidden = !on; d.querySelectorAll('.chip.mine').forEach((c, k) => c.classList.toggle('on', myNorm(list[k].data) === myNorm(getData()))); };
    const sched = () => { if (!q) q = requestAnimationFrame(check); };
    root.addEventListener('input', sched); root.addEventListener('change', sched); root.addEventListener('click', sched);
    d.querySelector('[data-upd]').onclick = () => { list[lastI] = { name: last.name, data: JSON.parse(JSON.stringify(getData() || {})) }; mySet(cat, list); renderInspector.force = true; renderInspector(); toast('已更新「' + last.name + '」'); };
    d.querySelector('[data-new]').onclick = () => saveAs(last.name + ' 2');
  }
}
function askText(msg, def) {
  return new Promise(res => {
    const d = $('askTextDlg'), inp = $('askTextIn'); $('askTextMsg').textContent = msg; inp.value = def || '';
    const done = v => { d.close(); res(v); };
    $('askTextOk').onclick = () => done(inp.value.trim()); $('askTextNo').onclick = () => done(null);
    inp.onkeydown = e => { if (e.isComposing || e.keyCode === 229) return; if (e.key === 'Enter') { e.preventDefault(); done(inp.value.trim()); } };
    d.oncancel = e => { e.preventDefault(); done(null); };
    d.showModal(); inp.focus(); inp.select();
  });
}

function clipInspector(box, it) {
  const a = asset(it.assetId) || {};
  const tabs = [['basic', '基本', b => clipBasic(b, it, a)], ['color', '調色', b => colorPanel(b, it)]];
  if (a.hasAudio) tabs.push(['audio', '聲音', b => audioPanel(b, it, a)]);
  tabs.push(['frame', '畫面', b => appendFrame(b, it)], ['speed', '速度', b => speedPanel(b, it)], ['trans', '轉場', b => appendTrans(b, it)]);
  tabbed(box, `<h2>影片片段</h2><p class="sub">${esc(a.name || '')}</p>`, tabs);
}
function clipBasic(box, it, a) {
  box.innerHTML = `<dl class="kv"><dt>長度</dt><dd>${fmtTC(itemDur(it))}</dd><dt>從原始影片</dt><dd>${fmtTC(it.in)} → ${fmtTC(it.out)}</dd><dt>在時間軸</dt><dd>${fmtTC(it._s)} 開始</dd></dl>
    <div class="row wrap"><button class="btn sm" id="iSplit">✂ 在播放頭切割</button><button class="btn sm" id="iDup">複製一份</button><button class="btn sm danger" id="iDel">刪除</button></div>
    <div class="row wrap"><button class="btn sm" id="iIn">頭剪到播放頭</button><button class="btn sm" id="iOut">尾剪到播放頭</button></div>
    <p class="hint">拖曳片段兩側邊緣可以修剪頭尾；按住片段拖曳可以換順序。</p>
    ${a.hasAudio ? `<h3>停頓</h3><p class="hint">${envReady(a) ? '自動找出沒有說話的地方剪掉。' : '聲音分析中，完成後就能用。'}</p><button class="btn sm" id="sil" ${envReady(a) ? '' : 'disabled'}>剪掉這段的停頓…</button>` : ''}
    <h3>目前套用</h3><p class="hint">${[hasColor(it.color) ? '調色' : '', it.muted ? '靜音' : (it.volume ?? 1) !== 1 ? '音量 ' + Math.round((it.volume ?? 1) * 100) + '%' : '', (it.fadeIn || it.fadeOut) ? '聲音淡入淡出' : '', it.tf && (it.tf.fit || it.tf.zoom || it.tf.rot || it.tf.flip) ? '畫面調整' : '', sp(it) !== 1 ? sp(it) + ' 倍速' : '', it.trans && it.trans.type !== 'none' ? '轉場' : ''].filter(Boolean).join('、') || '沒有特別設定'}</p>`;
  const $b = q => box.querySelector(q);
  $b('#iSplit').onclick = () => splitAt(P.t);
  $b('#iDel').onclick = deleteSel;
  $b('#iDup').onclick = () => { commit(); const b = JSON.parse(JSON.stringify(it)); b.id = uid(); b.trans = null; P.main.splice(P.main.indexOf(it) + 1, 0, b); select({ kind: 'item', id: b.id }, true); changed(); };
  $b('#iIn').onclick = () => { const off = P.t - it._s; if (off <= 0.05 || off >= itemDur(it) - 0.05) return toast('請先把播放頭移到這個片段中間'); commit(); it.in += off * sp(it); P.t = it._s; changed(); };
  $b('#iOut').onclick = () => { const off = P.t - it._s; if (off <= 0.05 || off >= itemDur(it) - 0.05) return toast('請先把播放頭移到這個片段中間'); commit(); it.out = it.in + off * sp(it); changed(); };
  if ($b('#sil')) $b('#sil').onclick = () => openSilence([it.id]);
}
const presetName = n => { try { return (JSON.parse(localStorage.getItem('vedit.presetNames') || '{}'))[n] || n; } catch (e) { return n; } };
function setPresetName(orig, nm) { let m = {}; try { m = JSON.parse(localStorage.getItem('vedit.presetNames') || '{}'); } catch (e) {} nm = (nm || '').trim(); if (!nm || nm === orig) delete m[orig]; else m[orig] = nm; try { localStorage.setItem('vedit.presetNames', JSON.stringify(m)); } catch (e) {} toast(nm && nm !== orig ? '已改名為「' + nm + '」' : '已恢復原名「' + orig + '」'); }
const colorDesc = c => COLOR_SLIDERS.flatMap(([, l]) => l).filter(([k]) => c && c[k]).map(([k, n]) => n.replace(/（.*）/, '') + ' ' + signed(c[k])).join('、') || '原色';
function colorPanel(box, it) {
  const c = { ...COLOR0, ...(it.color || {}) };
  const same = (a, b) => Object.keys(COLOR0).every(k => (a[k] || 0) === (b[k] || 0));
  const curK = COLOR_PRESETS.findIndex(p => same(p[1], c));
  if (curK >= 0 && !colorPanel.g) colorPanel.g = COLOR_PRESETS[curK][2];
  const g = colorPanel.g || COLOR_GROUPS[0], ren = !!colorPanel.ren;
  box.insertAdjacentHTML('beforeend', `<div class="pregroups" id="cGrp">${COLOR_GROUPS.map(x => `<button data-g="${x}" aria-pressed="${x === g}">${x}</button>`).join('')}</div>
    ${ren ? '<p class="hint" style="margin:0 0 6px">點一下要改名的風格（名字留空就恢復原名）</p>' : ''}
    <div class="chips${ren ? ' renaming' : ''}" id="cPre">${COLOR_PRESETS.map(([n, , gg], k) => gg === g ? `<button class="chip" data-k="${k}" aria-pressed="${k === curK}">${esc(presetName(n))}</button>` : '').join('')}</div><div class="renrow"><button class="ren" id="cRen" aria-pressed="${ren}">${ren ? '✓ 改好了' : '✎ 幫風格改名'}</button></div>`);
  box.querySelector('#cRen').onclick = () => { colorPanel.ren = !ren; renderInspector.force = true; renderInspector(); };
  hscroll(box.querySelector('#cPre'));
  box.querySelector('#cGrp').onclick = e => { const b = e.target.closest('button'); if (!b) return; colorPanel.g = b.dataset.g; renderInspector.force = true; renderInspector(); };
  myPresets(box, 'color', '調色', () => it.color || { ...COLOR0 }, d => it.color = d, colorDesc);
  const col = () => (it.color = it.color || { ...COLOR0 });
  subPanels(box, 'color', COLOR_SLIDERS.map(([g, list]) => [g, g, body => {
    body.innerHTML = list.map(([k, n, mn, mx]) => slHtml('c_' + k, n.replace(/（(.*)）/, '<small>$1</small>'), mn, mx, 1, (it.color || c)[k] || 0)).join('');
    for (const [k] of list) bindRange(body.querySelector('#c_' + k), v => col()[k] = v, false, body.querySelector('#c_' + k + 'V'), signed);
  }]));
  const tools = document.createElement('div'); tools.className = 'row wrap'; tools.style.marginTop = '8px';
  tools.innerHTML = `<button class="btn sm primary" id="cRef">參考配色…</button><button class="btn sm" id="cCmp">按住看原色</button><button class="btn sm" id="cReset">重設</button><button class="btn sm" id="cAll">套用到全部</button>`;
  box.append(tools);
  const $b = q => box.querySelector(q);
  $b('#cPre').querySelectorAll('button').forEach(b => b.onclick = async () => {
    if (colorPanel.ren) { const orig = COLOR_PRESETS[+b.dataset.k][0], nm = await askText('幫「' + presetName(orig) + '」取新名字（原名：' + orig + '）', presetName(orig)); if (nm === null) return; setPresetName(orig, nm); renderInspector.force = true; renderInspector(); return; }
    commit(); it.color = { ...COLOR_PRESETS[+b.dataset.k][1] }; renderInspector.force = true; changed();
  });
  $b('#cRef').onclick = () => openRefDlg(it);
  $b('#cReset').onclick = () => { commit(); delete it.color; renderInspector.force = true; changed(); };
  $b('#cAll').onclick = () => { commit(); for (const x of P.main) if (x.type === 'clip' || x.type === 'image') x.color = { ...(it.color || COLOR0) }; changed(); toast('已套用到全部影片和照片'); };
  const cmp = $b('#cCmp'); let saved = null;
  const on = e => { e.preventDefault(); saved = it.color; it.color = null; if (!playing) draw(); };
  const off = () => { if (saved !== null) { it.color = saved; saved = null; if (!playing) draw(); } };
  cmp.addEventListener('pointerdown', on); cmp.addEventListener('pointerup', off); cmp.addEventListener('pointerleave', off);
}
/* ---------- 參考配色：貼一張喜歡的截圖，自動算出調色數值 ---------- */
let refImg = null, refItem = null, refResult = null, refAutoVals = null, refSrc = null;
function clipSource(it) {
  if (it.type === 'image') { const b = bitmapFor(it.assetId); return b && b.img ? [b.img, b.img.width, b.img.height] : null; }
  const v = vids.get(it.assetId); return v && v.readyState >= 2 && v.videoWidth ? [v, v.videoWidth, v.videoHeight] : null;
}
function paintTo(cvId, src, sw, sh, c) {
  const cv = $(cvId), w = 360, h = Math.round(360 * sh / sw); cv.width = w; cv.height = h;
  const g = cv.getContext('2d');
  if (c) { const im = gradedPixels(src, sw, sh, c, w, h); g.putImageData(im, 0, 0); } else g.drawImage(src, 0, 0, w, h);
  if (c && c.vignette) { const gr = g.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.hypot(w, h) / 2); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, `rgba(0,0,0,${Math.min(0.85, c.vignette / 100 * 0.85)})`); g.fillStyle = gr; g.fillRect(0, 0, w, h); }
}
let refPaintQ = 0;
function refRepaint() {
  if (refPaintQ) return;
  refPaintQ = requestAnimationFrame(() => { refPaintQ = 0; if (!refSrc || !refResult) return; paintTo('refCvAfter', refSrc[0], refSrc[1], refSrc[2], refResult); $('refVals').innerHTML = '<b>目前的數值：</b>' + esc(colorDesc(refResult)); });
}
function buildRefAdj() {
  const grid = $('refAdjGrid');
  grid.innerHTML = COLOR_SLIDERS.map(([gname, list]) => `<div class="refadj-col"><div class="refadj-g">${gname}</div>${list.map(([k, n, mn, mx]) => `<label class="refrow"><span>${n.replace(/（(.*)）/, '<small>$1</small>')}</span><input type="range" data-k="${k}" min="${mn}" max="${mx}" step="1" value="${refResult[k] || 0}"><output>${signed(refResult[k] || 0)}</output></label>`).join('')}</div>`).join('');
  grid.querySelectorAll('input[type=range]').forEach(r => {
    r.oninput = () => { refResult[r.dataset.k] = +r.value; r.nextElementSibling.textContent = signed(+r.value); refRepaint(); };
    r.ondblclick = () => { r.value = 0; r.oninput(); };
  });
  $('refAdj').hidden = false;
}
$('refAuto').onclick = e => { e.stopPropagation(); if (!refAutoVals) return; refResult = { ...refAutoVals }; buildRefAdj(); refRepaint(); };
async function openRefDlg(it) {
  if (!canGrade()) return toast('這台裝置的瀏覽器不支援進階調色，沒辦法用參考配色');
  refItem = it;
  // 播放頭不在這段上，就移過來，才拿得到這段的畫面
  if (P.t < it._s || P.t >= it._s + itemDur(it)) { setTime(it._s + Math.min(1, itemDur(it) / 2)); await new Promise(r => setTimeout(r, 450)); }
  $('refDlg').showModal(); $('refPaste').focus();
  $('refCrop').hidden = true;
  if (refImg) runRef(); else { $('refAdj').hidden = true; $('refEmpty').hidden = false; $('refGrid').hidden = true; $('refVals').textContent = ''; ['refApply', 'refAll', 'refSave'].forEach(id => $(id).disabled = true); }
}
async function setRefImage(blob) {
  if (!blob || !/^image\//.test(blob.type)) return toast('請貼上或選擇一張圖片');
  try { refImg = await createImageBitmap(blob); } catch (e) { return toast('讀不出這張圖片'); }
  runRef();
}
// 從另一個分頁擷取：瀏覽器會問要分享哪個分頁，抓一張畫面後馬上停止分享
let cropSrc = null, cropSel = null;
async function captureTab() {
  let st;
  try { st = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'browser' }, audio: false, selfBrowserSurface: 'exclude', preferCurrentTab: false }); }
  catch (e) { if (e && e.name !== 'NotAllowedError') toast('沒辦法擷取：' + (e.message || e)); return; }
  try {
    const v = document.createElement('video'); v.muted = true; v.srcObject = st; await v.play();
    await new Promise(r => setTimeout(r, 350));
    const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; c.getContext('2d').drawImage(v, 0, 0);
    cropSrc = c; showCrop();
  } finally { st.getTracks().forEach(t => t.stop()); }
}
function showCrop() {
  $('refEmpty').hidden = true; $('refGrid').hidden = true; $('refCrop').hidden = false; cropSel = null; $('refCropBox').hidden = true;
  const cv = $('refCropCv'), s = Math.min(1, 560 / cropSrc.width); cv.width = Math.round(cropSrc.width * s); cv.height = Math.round(cropSrc.height * s);
  cv.getContext('2d').drawImage(cropSrc, 0, 0, cv.width, cv.height);
  // 自動猜影片範圍：找畫面裡最大的「不是一整片白或黑」的區塊太複雜，先讓使用者框
}
{
  const cv = $('refCropCv'), box = $('refCropBox'); let st = null;
  const pt = e => { const r = cv.getBoundingClientRect(); return [clamp((e.clientX - r.left) / r.width, 0, 1), clamp((e.clientY - r.top) / r.height, 0, 1)]; };
  const show = () => { if (!cropSel) { box.hidden = true; return; } const [x, y, w, h] = cropSel; Object.assign(box.style, { left: x * 100 + '%', top: y * 100 + '%', width: w * 100 + '%', height: h * 100 + '%' }); box.hidden = false; };
  cv.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); cv.setPointerCapture(e.pointerId); st = pt(e); cropSel = null; show(); });
  cv.addEventListener('pointermove', e => { if (!st) return; const [x, y] = pt(e); cropSel = [Math.min(st[0], x), Math.min(st[1], y), Math.abs(x - st[0]), Math.abs(y - st[1])]; show(); });
  cv.addEventListener('pointerup', () => { st = null; if (cropSel && (cropSel[2] < 0.03 || cropSel[3] < 0.03)) { cropSel = null; show(); } });
  cv.addEventListener('click', e => e.stopPropagation());
}
$('refCropNo').onclick = e => { e.stopPropagation(); $('refCrop').hidden = true; if (refImg) $('refGrid').hidden = false; else $('refEmpty').hidden = false; };
$('refCropOk').onclick = async e => {
  e.stopPropagation();
  const [x, y, w, h] = cropSel || [0, 0, 1, 1], W = cropSrc.width, H = cropSrc.height;
  refImg = await createImageBitmap(cropSrc, Math.round(x * W), Math.round(y * H), Math.max(2, Math.round(w * W)), Math.max(2, Math.round(h * H)));
  $('refCrop').hidden = true; runRef();
};
$('refTab').onclick = e => { e.stopPropagation(); captureTab(); };
$('refTab').hidden = !(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
function runRef() {
  const src = clipSource(refItem);
  if (!src) { $('refVals').textContent = '還讀不到這段的畫面，請先按一下播放再試一次'; return; }
  refSrc = src;
  // 參考圖：去掉黑邊
  const full = document.createElement('canvas'), s = Math.min(1, 480 / refImg.width); full.width = Math.round(refImg.width * s); full.height = Math.round(refImg.height * s);
  const fg = full.getContext('2d', { willReadFrequently: true }); fg.drawImage(refImg, 0, 0, full.width, full.height);
  const box = Match.trimBorders(fg.getImageData(0, 0, full.width, full.height));
  const crop = document.createElement('canvas'); crop.width = box.w; crop.height = box.h; crop.getContext('2d').drawImage(full, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
  const refStats = Match.stats(gradedPixels(crop, crop.width, crop.height, null));
  $('refEmpty').hidden = true; $('refGrid').hidden = false; $('refVals').textContent = '計算中…';
  paintTo('refCvRef', crop, crop.width, crop.height, null);
  paintTo('refCvBefore', src[0], src[1], src[2], null);
  setTimeout(() => {
    refResult = Match.match(src[0], src[1], src[2], refStats); refAutoVals = { ...refResult };
    paintTo('refCvAfter', src[0], src[1], src[2], refResult);
    $('refVals').innerHTML = '<b>算出來的數值：</b>' + esc(colorDesc(refResult));
    buildRefAdj();
    ['refApply', 'refAll', 'refSave'].forEach(id => $(id).disabled = false);
  }, 30);
}
$('refPick').onclick = e => { e.stopPropagation(); $('refFile').click(); };
$('refFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) setRefImage(f); };
$('refPaste').onclick = e => { if (e.target.closest('#refCrop')) return; if (e.target.closest('.refswap')) return; if (e.target === $('refPaste') || e.target.closest('#refGrid')) $('refFile').click(); };
$('refDlg').addEventListener('paste', e => { const f = [...(e.clipboardData?.files || [])].find(x => x.type.startsWith('image/')); if (f) { e.preventDefault(); setRefImage(f); } else toast('剪貼簿裡沒有圖片，請先截圖再貼上'); });
$('refPaste').addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); $('refPaste').classList.add('over'); });
$('refPaste').addEventListener('dragleave', () => $('refPaste').classList.remove('over'));
$('refPaste').addEventListener('drop', e => { e.preventDefault(); e.stopPropagation(); $('refPaste').classList.remove('over'); const f = [...e.dataTransfer.files].find(x => x.type.startsWith('image/')); if (f) setRefImage(f); });
$('refClose').onclick = () => $('refDlg').close();
$('refClear').onclick = e => { e.stopPropagation(); refImg = null; refResult = null; $('refAdj').hidden = true; $('refGrid').hidden = true; $('refCrop').hidden = true; $('refEmpty').hidden = false; $('refVals').textContent = ''; ['refApply', 'refAll', 'refSave'].forEach(id => $(id).disabled = true); $('refPaste').focus(); };
$('refApply').onclick = () => { if (!refResult) return; commit(); refItem.color = { ...refResult }; renderInspector.force = true; changed(); $('refDlg').close(); toast('已套用參考配色，可以在下面再微調'); };
$('refAll').onclick = () => { if (!refResult) return; commit(); for (const x of P.main) if (x.type === 'clip' || x.type === 'image') x.color = { ...refResult }; renderInspector.force = true; changed(); $('refDlg').close(); toast('已把參考配色套用到全部影片和照片'); };
$('refSave').onclick = async () => {
  if (!refResult) return; const name = await askText('幫這組調色取個名字', '參考配色 ' + (myGet('color').length + 1)); if (!name) return;
  const list = myGet('color'), i = list.findIndex(x => x.name === name), rec = { name, data: { ...refResult } };
  if (i >= 0) list[i] = rec; else list.push(rec); mySet('color', list); renderInspector.force = true; renderInspector(); toast('已存成「' + name + '」，以後在「我的調色」一鍵套用');
};

function audioPanel(box, it, a) {
  box.innerHTML = `${slHtml('aV', '音量', 0, 200, 1, Math.round((it.volume ?? 1) * 100))}
    <label class="chk"><input type="checkbox" id="aM" ${it.muted ? 'checked' : ''}> 靜音</label>
    <div class="grid2"><label>淡入（秒）<input type="number" id="aFi" min="0" max="10" step="0.5" value="${it.fadeIn || 0}"></label><label>淡出（秒）<input type="number" id="aFo" min="0" max="10" step="0.5" value="${it.fadeOut || 0}"></label></div>
    <div class="row wrap"><button class="btn sm" id="aAll">聲音設定套用到全部片段</button></div>`;
  myPresets(box, 'audio', '聲音設定', () => ({ volume: it.volume ?? 1, muted: !!it.muted, fadeIn: it.fadeIn || 0, fadeOut: it.fadeOut || 0 }), d => Object.assign(it, d),
    d => '音量 ' + Math.round((d.volume ?? 1) * 100) + '%' + (d.muted ? '、靜音' : '') + '、淡入 ' + (d.fadeIn || 0) + ' 秒、淡出 ' + (d.fadeOut || 0) + ' 秒');
  const $b = q => box.querySelector(q);
  bindRange($b('#aV'), v => it.volume = v / 100, false, $b('#aVV'), pct);
  $b('#aM').onchange = e => { commit(); it.muted = e.target.checked; changed(); };
  const num = (id, key) => $b(id).onchange = e => { commit(); it[key] = clamp(parseFloat(e.target.value) || 0, 0, Math.min(10, itemDur(it) / 2)); renderInspector.force = true; changed(); };
  num('#aFi', 'fadeIn'); num('#aFo', 'fadeOut');
  $b('#aAll').onclick = () => { commit(); for (const x of P.main) if (x.type === 'clip') { x.volume = it.volume ?? 1; x.muted = !!it.muted; x.fadeIn = it.fadeIn || 0; x.fadeOut = it.fadeOut || 0; } changed(); toast('已套用到全部片段'); };
}
function speedPanel(box, it) {
  box.innerHTML = `<div class="chips" id="spPre">${[0.5, 0.75, 1, 1.25, 1.5, 2, 3].map(v => `<button class="chip" data-v="${v}" aria-pressed="${sp(it) === v}">${v}x</button>`).join('')}</div>
    ${slHtml('spR', '自訂速度', 0.25, 4, 0.05, sp(it))}
    <p class="hint">變速時聲音會保持原本的音調，不會變成卡通聲。</p>`;
  const $b = q => box.querySelector(q);
  const setSpeed = v => { const keepSrc = srcAt(it, clamp(P.t, it._s, it._s + itemDur(it))); it.speed = v; total = layout(); P.t = tlOf(it, keepSrc); };
  $b('#spPre').querySelectorAll('button').forEach(b => b.onclick = () => { commit(); setSpeed(+b.dataset.v); renderInspector.force = true; changed(); });
  bindRange($b('#spR'), v => setSpeed(v), true, $b('#spRV'), v => (+v).toFixed(2) + 'x');
}
function section(box, html) { const d = document.createElement('div'); d.innerHTML = html; box.append(d); return q => d.querySelector(q); }
/* 字的大小用數字表示：1080p 畫面上的字高（像素） */
const PXK = 10.8;
const sizeHtml = (id, label, pct, minP, maxP) => `<div class="srow sz" title="數字＝1080p 畫面上的字高（像素）"><span class="sl">${label}</span><input type="range" id="${id}" min="${minP}" max="${maxP}" step="0.05" value="${pct}" aria-label="${label}"><input type="number" id="${id}N" min="${Math.round(minP * PXK)}" max="${Math.round(maxP * PXK)}" step="1" value="${Math.round(pct * PXK)}" aria-label="${label}（數字，1080p 畫面上的字高）"></div>`;
function bindSize(root, id, set, after) {
  const r = root.querySelector('#' + id), n = root.querySelector('#' + id + 'N');
  const refresh = () => { renderTimeline(); if (!playing) draw(); scheduleSave(); after && after(); };
  r.onpointerdown = beginEdit; r.onkeydown = beginEdit;
  r.oninput = () => { set(+r.value); n.value = Math.round(r.value * PXK); refresh(); };
  r.onchange = () => endEdit();
  n.onchange = () => { const v = clamp((+n.value || 0) / PXK, +r.min, +r.max); commit(); set(v); r.value = v; n.value = Math.round(v * PXK); refresh(); };
}
const slHtml = (id, label, min, max, step, val) => `<div class="srow"><span class="sl">${label}</span><input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${val}" aria-label="${label}"><b id="${id}V" class="sv"></b></div>`;
function localSub(box, key) {
  const bar = box.querySelector(`.subtabs[data-local="${key}"]`); if (!bar) return;
  const show = k => { subMem[key] = k; bar.querySelectorAll('button').forEach(b => b.setAttribute('aria-selected', b.dataset.s === k)); box.querySelectorAll('.sp[data-sub]').forEach(d => { if (d.parentElement === bar.parentElement) d.hidden = d.dataset.sub !== k; }); };
  bar.querySelectorAll('button').forEach(b => b.onclick = () => show(b.dataset.s));
  show(subMem[key] && bar.querySelector(`[data-s="${subMem[key]}"]`) ? subMem[key] : bar.querySelector('button').dataset.s);
}
/* 小分頁：一次只顯示一組，記住上次看哪組 */
const subMem = {};
function subPanels(box, key, groups) {
  const cur = groups.find(g => g[0] === subMem[key]) || groups[0];
  const bar = document.createElement('div'); bar.className = 'subtabs';
  bar.innerHTML = groups.map(([k, n]) => `<button data-s="${k}" aria-selected="${k === cur[0]}">${n}</button>`).join('');
  const body = document.createElement('div'); box.append(bar, body);
  bar.querySelectorAll('button').forEach(b => b.onclick = () => { subMem[key] = b.dataset.s; bar.querySelectorAll('button').forEach(x => x.setAttribute('aria-selected', x === b)); body.textContent = ''; groups.find(g => g[0] === b.dataset.s)[2](body); });
  cur[2](body);
}
/* 選項按鈕太多時橫向排一列，用滾輪也能左右捲 */
function hscroll(el) { if (!el) return; el.classList.add('hs'); el.addEventListener('wheel', e => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { el.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false }); }
/* 畫面調整：填滿方式、縮放、位置、旋轉 */
function appendFrame(box, it) {
  const tf = it.tf || {}, fit = tf.fit || (it.type === 'image' ? 'cover' : 'contain');
  const $b = section(box, `<h3 style="margin-top:2px">填滿方式</h3>
    <div class="chips" id="fFit">${FITS.map(([k, n]) => `<button class="chip" data-k="${k}" aria-pressed="${fit === k}" title="${n}">${n.split('（')[0]}</button>`).join('')}</div>
    ${slHtml('fZ', '放大', 1, 3, 0.01, tf.zoom || 1)}${slHtml('fX', '左右', -1, 1, 0.01, tf.x || 0)}${slHtml('fY', '上下', -1, 1, 0.01, tf.y || 0)}
    <div class="row wrap"><button class="btn sm" id="fRl">↺ 左轉</button><button class="btn sm" id="fRr">↻ 右轉</button><button class="btn sm" id="fFl">↔ 翻轉</button><button class="btn sm" id="fRs">重設</button></div>
    <div class="row wrap"><button class="btn sm" id="fAll">畫面設定套用到全部</button></div>`);
  const T = () => (it.tf = it.tf || {});
  $b('#fFit').querySelectorAll('button').forEach(b => b.onclick = () => { commit(); T().fit = b.dataset.k; renderInspector.force = true; changed(); });
  bindRange($b('#fZ'), v => T().zoom = v, false, $b('#fZV'), v => (+v).toFixed(2) + 'x');
  bindRange($b('#fX'), v => T().x = v, false, $b('#fXV'), v => Math.round(v * 100));
  bindRange($b('#fY'), v => T().y = v, false, $b('#fYV'), v => Math.round(v * 100));
  $b('#fRl').onclick = () => { commit(); T().rot = ((T().rot || 0) + 270) % 360; changed(); };
  $b('#fRr').onclick = () => { commit(); T().rot = ((T().rot || 0) + 90) % 360; changed(); };
  $b('#fFl').onclick = () => { commit(); T().flip = !T().flip; changed(); };
  $b('#fRs').onclick = () => { commit(); delete it.tf; renderInspector.force = true; changed(); };
  $b('#fAll').onclick = () => { commit(); for (const x of P.main) if (x.type === 'clip' || x.type === 'image') x.tf = { ...(it.tf || {}) }; changed(); toast('已套用到全部影片和圖片'); };
  myPresets(box, 'frame', '畫面設定', () => it.tf || {}, d => it.tf = d, d => [(FITS.find(f => f[0] === d.fit) || [, '預設'])[1].split('（')[0], d.zoom ? '放大 ' + (+d.zoom).toFixed(2) + 'x' : '', d.rot ? '旋轉 ' + d.rot + '°' : '', d.flip ? '翻轉' : ''].filter(Boolean).join('、'));
}
/* 轉場（這段和前一段之間） */
function appendTrans(box, it) {
  const i = P.main.indexOf(it), tr = it.trans || { type: 'none', dur: 0.6 }, first = i === 0;
  const $b = section(box, `<h3 style="margin-top:2px">${first ? '開頭進場效果' : '和前一段之間的轉場'}</h3>
    <div class="trgrid" id="trT">${TRANSITIONS.filter(([k]) => !first || ['none', 'dissolve', 'black', 'white', 'zoom'].includes(k)).map(([k, n]) => `<button class="trchip" draggable="true" data-k="${k}" aria-pressed="${(tr.type || 'none') === k}">${trIcon(first && k === 'dissolve' ? 'black' : k)}<span>${first && k === 'dissolve' ? '從黑畫面淡入' : n}</span></button>`).join('')}</div>
    ${tr.type && tr.type !== 'none' ? slHtml('trD', '轉場長度（秒）', 0.2, 5, 0.1, tr.dur || 0.6) + `<div class="chips" id="trQ" style="margin:2px 0 6px">${[0.5, 1, 1.5, 2, 3, 4, 5].map(v => `<button class="chip" data-v="${v}" aria-pressed="${Math.abs((tr.dur || 0.6) - v) < 0.01}">${v} 秒</button>`).join('')}</div>` + (() => { const t = itemTrans(i); return t && t.d < (tr.dur || 0.6) - 0.05 ? `<p class="hint" style="margin:0 0 6px">片段比較短，實際只會做 ${t.d.toFixed(1)} 秒（轉場最長是前後片段長度的 9 成）</p>` : ''; })() : ''}
    <p class="hint desk-only" style="margin:0 0 6px">小技巧：可以直接把上面的轉場<b>拖到時間軸上任何一個接點</b></p>
    <div class="row wrap"><button class="btn sm" id="trAll">轉場套用到每一段</button></div>`);
  $b('#trT').querySelectorAll('.trchip').forEach(b => b.addEventListener('dragstart', e => { e.dataTransfer.setData('application/x-qcut-trans', b.dataset.k); e.dataTransfer.effectAllowed = 'copy'; document.body.classList.add('trdrag'); }));
  $b('#trT').querySelectorAll('.trchip').forEach(b => b.addEventListener('dragend', () => { document.body.classList.remove('trdrag'); trackMain.querySelectorAll('.jn.hot').forEach(x => x.classList.remove('hot')); }));
  $b('#trT').querySelectorAll('button').forEach(b => b.onclick = () => { commit(); it.trans = { type: b.dataset.k, dur: tr.dur || 0.6 }; renderInspector.force = true; changed(); P.t = it._s; setTime(Math.max(0, it._s - 0.4)); });
  if ($b('#trD')) bindRange($b('#trD'), v => it.trans.dur = v, false, $b('#trDV'), v => (+v).toFixed(1) + ' 秒');
  if ($b('#trQ')) $b('#trQ').querySelectorAll('button').forEach(b => b.onclick = () => { commit(); it.trans.dur = +b.dataset.v; renderInspector.force = true; changed(); setTime(Math.max(0, it._s - 0.4)); });
  $b('#trAll').onclick = () => { commit(); P.main.forEach((x, k) => { if (k > 0) x.trans = { ...(it.trans || { type: 'none' }) }; }); changed(); toast('已套用到每一段之間'); };
  myPresets(box, 'trans', '轉場', () => it.trans || { type: 'none', dur: 0.6 }, d => it.trans = d, d => (TRANSITIONS.find(t => t[0] === d.type) || [, '無'])[1] + ' ' + (d.dur || 0.6) + ' 秒');
}
function imageInspector(box, it) {
  const a = asset(it.assetId) || {};
  const $b = section(box, `<label>顯示幾秒</label><input type="number" id="iDur" min="0.3" max="600" step="0.5" value="${+itemDur(it).toFixed(2)}">
    <h3>動態效果</h3><div class="chips" id="kb">${KENBURNS.map(([k, n]) => `<button class="chip" data-k="${k}" aria-pressed="${(it.kb || 'none') === k}">${n}</button>`).join('')}</div>
    <div class="row wrap" style="margin-top:12px"><button class="btn sm" id="iSplit">✂ 在播放頭切割</button><button class="btn sm" id="iDup">複製一份</button><button class="btn sm danger" id="iDel">刪除</button></div>`);
  $b('#iDur').onchange = e => { const v = parseFloat(e.target.value); if (v > 0) { commit(); it.dur = clamp(v, 0.3, 3600); renderInspector.force = true; changed(); } };
  $b('#kb').querySelectorAll('button').forEach(b => b.onclick = () => { commit(); it.kb = b.dataset.k; renderInspector.force = true; changed(); P.t = it._s; setTime(it._s); });
  $b('#iSplit').onclick = () => splitAt(P.t);
  $b('#iDel').onclick = deleteSel;
  $b('#iDup').onclick = () => { commit(); const b = JSON.parse(JSON.stringify(it)); b.id = uid(); b.trans = null; P.main.splice(P.main.indexOf(it) + 1, 0, b); select({ kind: 'item', id: b.id }, true); changed(); };
}
/* 文字疊加 */
const OV_POS = [['上方', 0.5, 0.14], ['中間', 0.5, 0.5], ['下方', 0.5, 0.78], ['左下名牌', 0.06, 0.8], ['左上', 0.06, 0.12]];
function addOverlay() {
  if (playing) pause();
  if (!P.main.length) return toast('先加入影片');
  commit();
  const start = clamp(P.t, 0, Math.max(0, total - 0.5));
  const ov = { id: uid(), start, dur: Math.min(4, Math.max(1, total - start)), text: '輸入文字', style: 'box', anim: 'fade', font: 'Noto Sans TC', bold: true, size: 6, color: '#ffffff', bg: 'rgba(0,0,0,.65)', accent: '#f0a64a', x: 0.5, y: 0.14 };
  P.overlays.push(ov); P.t = start + 0.5; select({ kind: 'ov', id: ov.id }, true); changed();
  if (matchMedia('(max-width:900px)').matches) switchTab('props');
  setTimeout(() => { const ta = inspectorHost().querySelector('#oText'); if (ta && !matchMedia('(max-width:900px)').matches) { ta.focus(); ta.select(); } }, 40);
}
function ovInspector(box, ov) {
  const sw = ['#ffffff', '#1b1b1b', '#f0a64a', '#ffe14d', '#e9d8b7', '#2d6a4c', '#c4453a', '#3b6fd8'];
  const bgs = [['rgba(0,0,0,.65)', '半透明黑'], ['rgba(255,255,255,.9)', '白'], ['#f0a64a', '橘'], ['#2d6a4c', '綠'], ['#c4453a', '紅'], ['#3b6fd8', '藍']];
  box.innerHTML = `<h2>疊字</h2><p class="sub">可以直接在預覽畫面上拖曳位置。</p>
    <textarea id="oText" rows="2" aria-label="疊字文字">${esc(ov.text)}</textarea>
    <div class="subtabs" data-local="ov"><button data-s="a">樣式</button><button data-s="b">字型顏色</button><button data-s="c">時間</button></div>
    <div class="sp" data-sub="a"><label>樣式</label><div class="chips" id="oSty">${OV_STYLES.map(([k, n]) => `<button class="chip" data-k="${k}" aria-pressed="${ov.style === k}">${n}</button>`).join('')}</div>
    <label>出現方式</label><div class="chips" id="oAni">${OV_ANIMS.map(([k, n]) => `<button class="chip" data-k="${k}" aria-pressed="${ov.anim === k}">${n}</button>`).join('')}</div>
    <label>位置</label><div class="chips" id="oPos">${OV_POS.map(([n], k) => `<button class="chip" data-k="${k}">${n}</button>`).join('')}</div></div>
    <div class="sp" data-sub="b"><label style="margin-top:0">字型</label><select id="oFont">${FONTS.map(f => `<option value="${f.id}" ${f.id === ov.font ? 'selected' : ''} style="font-family:'${f.id}'">${f.name}</option>`).join('')}</select>
    <label class="chk"><input type="checkbox" id="oBold" ${ov.bold !== false ? 'checked' : ''}> 粗體</label>
    ${sizeHtml('oSize', '字的大小', ov.size || 6, 2, 16)}
    <label>字的顏色</label><div class="colors" id="oCol">${sw.map(c => `<button style="background:${c}" data-c="${c}" aria-label="${c}" aria-pressed="${c === ov.color}"></button>`).join('')}<input type="color" value="${/^#/.test(ov.color) ? ov.color : '#ffffff'}" aria-label="自訂顏色"></div>
    ${['box', 'lower'].includes(ov.style) ? `<label>底色</label><div class="colors" id="oBg">${bgs.map(([c, n]) => `<button style="background:${c}" data-c="${c}" title="${n}" aria-label="${n}" aria-pressed="${c === ov.bg}"></button>`).join('')}</div>` : ''}
 </div>
    <div class="sp" data-sub="c"><div class="grid2"><label>開始（秒）<input type="number" id="oSt" min="0" step="0.1" value="${+ov.start.toFixed(2)}"></label><label>顯示幾秒<input type="number" id="oDu" min="0.3" step="0.1" value="${+ov.dur.toFixed(2)}"></label></div>
    <div class="row wrap" style="margin-top:10px"><button class="btn sm" id="oHere">移到播放頭</button><button class="btn sm" id="oDup">複製一份</button><button class="btn sm danger" id="oDel">刪除</button></div></div>`;
  localSub(box, 'ov');
  const $b = q => box.querySelector(q);
  const live = () => { renderTimeline(); if (!playing) draw(); scheduleSave(); };
  const ta = $b('#oText'); ta.onfocus = beginEdit; ta.onblur = endEdit; ta.oninput = () => { ov.text = ta.value; live(); };
  const chips = (id, key) => $b(id).querySelectorAll('button').forEach(b => b.onclick = () => { commit(); ov[key] = b.dataset.k; if (key === 'style' && b.dataset.k === 'lower') { ov.x = 0.06; ov.y = 0.8; } renderInspector.force = true; changed(); });
  chips('#oSty', 'style'); chips('#oAni', 'anim');
  $b('#oPos').querySelectorAll('button').forEach(b => b.onclick = () => { const [, x, y] = OV_POS[+b.dataset.k]; commit(); ov.x = x; ov.y = y; changed(); });
  $b('#oFont').onchange = e => { commit(); ov.font = e.target.value; changed(); };
  $b('#oBold').onchange = e => { commit(); ov.bold = e.target.checked; changed(); };
  bindSize(box, 'oSize', v => ov.size = v);
  const colorPick = (id, key) => { const g = $b(id); if (!g) return; g.querySelectorAll('button').forEach(b => b.onclick = () => { commit(); ov[key] = b.dataset.c; renderInspector.force = true; changed(); }); const ci = g.querySelector('input[type=color]'); if (ci) { ci.onfocus = beginEdit; ci.oninput = () => { ov[key] = ci.value; live(); }; ci.onchange = () => { endEdit(); }; } };
  colorPick('#oCol', 'color'); colorPick('#oBg', 'bg');
  $b('#oSt').onchange = e => { commit(); ov.start = Math.max(0, parseFloat(e.target.value) || 0); changed(); };
  $b('#oDu').onchange = e => { commit(); ov.dur = Math.max(0.3, parseFloat(e.target.value) || 1); changed(); };
  $b('#oHere').onclick = () => { commit(); ov.start = P.t; renderInspector.force = true; changed(); };
  $b('#oDup').onclick = () => { commit(); const b = { ...ov, id: uid(), start: ov.start + ov.dur }; P.overlays.push(b); select({ kind: 'ov', id: b.id }, true); changed(); };
  $b('#oDel').onclick = deleteSel;
}
/* Logo 浮水印 */
// 自動去背：四周幾乎都是同一個顏色（例如簡報匯出的藍底、綠底、白底）就把那個顏色去掉
function keyOutBackground(c, opt = {}) {
  const g = c.getContext('2d', { willReadFrequently: true }), W = c.width, H = c.height, im = g.getImageData(0, 0, W, H), d = im.data;
  const px = (x, y) => (y * W + x) * 4;
  // 已經有透明的就不動
  let transp = 0; for (let x = 0; x < W; x += 4) { if (d[px(x, 0) + 3] < 250) transp++; if (d[px(x, H - 1) + 3] < 250) transp++; }
  if (transp > W / 8 && !opt.color) return null;
  const border = [];
  for (let x = 0; x < W; x += 3) border.push(px(x, 0), px(x, H - 1));
  for (let y = 0; y < H; y += 3) border.push(px(0, y), px(W - 1, y));
  const med = k => { const v = border.map(i => d[i + k]).sort((a, b) => a - b); return v[v.length >> 1]; };
  const bg = opt.color ? [1, 3, 5].map(k => parseInt(opt.color.slice(k, k + 2), 16)) : [med(0), med(1), med(2)];
  const dist = i => Math.hypot(d[i] - bg[0], d[i + 1] - bg[1], d[i + 2] - bg[2]);
  if (!opt.color && border.filter(i => dist(i) < 30).length < border.length * 0.85) return null; // 背景不是單一顏色
  const tol = opt.tol ?? 20, soft = opt.soft ?? 100, spill = opt.spill ?? 70;
  const c0 = tol / 100 * 0.6 - 0.12, w = 0.05 + soft / 100 * 0.95, keep = 1 - spill / 100;
  // 有顏色的背景（藍幕、綠幕…）：看「背景主色比其他顏色多出多少」來決定透明度，
  // 陰影、反鋸齒邊緣裡混到的背景色也能扣乾淨，不會留下一圈藍藍的
  const kc = bg.indexOf(Math.max(...bg)), oc = [0, 1, 2].filter(k => k !== kc), bgS = bg[kc] - Math.max(bg[oc[0]], bg[oc[1]]);
  const colored = bgS > 50;
  for (let i = 0; i < d.length; i += 4) {
    let a;
    if (colored) a = (1 - (d[i + kc] - Math.max(d[i + oc[0]], d[i + oc[1]])) / bgS - c0) / w;
    else a = (dist(i) - (10 + tol * 0.75)) / (8 + soft * 0.6);
    a = Math.min(1, Math.max(0, a)); if (a < 0.06) a = 0; else if (a > 0.95) a = 1;
    if (a === 0) { d[i + 3] = 0; continue; }
    if (a < 1) for (let k = 0; k < 3; k++) d[i + k] = Math.max(0, Math.min(255, (d[i + k] - bg[k] * (1 - a)) / a));
    if (colored) { const m = Math.max(d[i + oc[0]], d[i + oc[1]]); if (d[i + kc] > m) d[i + kc] = Math.round(m + (d[i + kc] - m) * keep); } // 去掉殘留的背景色光暈
    d[i + 3] = Math.round(a * 255);
  }
  g.putImageData(im, 0, 0);
  return '#' + bg.map(v => v.toString(16).padStart(2, '0')).join('');
}
function cropToContent(c) {
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, W = c.width, H = c.height;
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (d[(y * W + x) * 4 + 3] > 10) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return null;
  const pad = Math.round(Math.max(W, H) * 0.004); x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(W - 1, x1 + pad); y1 = Math.min(H - 1, y1 + pad);
  const o = document.createElement('canvas'); o.width = x1 - x0 + 1; o.height = y1 - y0 + 1; o.getContext('2d').drawImage(c, x0, y0, o.width, o.height, 0, 0, o.width, o.height);
  return { canvas: o, rect: { x: x0 / W, y: y0 / H, w: o.width / W, h: o.height / H } };
}
// 依照藍幕去背的設定，從原圖重新做出 Logo
function processLogo(rawCanvas, key) {
  let c = document.createElement('canvas'); c.width = rawCanvas.width; c.height = rawCanvas.height; c.getContext('2d').drawImage(rawCanvas, 0, 0);
  let keyed = null, rect = null;
  if (!key || key.on !== false) keyed = keyOutBackground(c, key || {});
  const fullFrame = c.width >= 640 && Math.abs(c.width / c.height - 16 / 9) < 0.08 || Math.abs(c.width / c.height - 9 / 16) < 0.05;
  if (keyed) { const r = cropToContent(c); if (r) { c = r.canvas; if (fullFrame) rect = r.rect; } }
  const s = Math.min(1, 700 / Math.max(c.width, c.height)), o = document.createElement('canvas');
  o.width = Math.max(1, Math.round(c.width * s)); o.height = Math.max(1, Math.round(c.height * s)); o.getContext('2d').drawImage(c, 0, 0, o.width, o.height);
  return { img: o.toDataURL('image/png'), keyed, rect };
}
const loadImg = src => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
async function rawCanvasOf(lg) { const im = await loadImg(lg.raw); const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight; c.getContext('2d').drawImage(im, 0, 0); return c; }
async function setLogoFromFile(file) {
  if (!file) return toast('請先重新連結這張圖片');
  try {
    const bm = await createImageBitmap(file), s0 = Math.min(1, 1600 / Math.max(bm.width, bm.height));
    const c = document.createElement('canvas'); c.width = Math.round(bm.width * s0); c.height = Math.round(bm.height * s0);
    c.getContext('2d').drawImage(bm, 0, 0, c.width, c.height);
    const opaque = !keyOutBackground.hasAlpha(c), raw = opaque ? c.toDataURL('image/jpeg', 0.93) : c.toDataURL('image/png');
    const r = processLogo(c, { on: true });
    commit();
    P.logo = { img: r.img, raw, key: { on: !!r.keyed, color: r.keyed || null, tol: 20, soft: 100, spill: 70 }, pos: r.rect ? 'orig' : (P.logo && P.logo.pos !== 'orig' && P.logo.pos) || 'tr', size: r.rect ? +(r.rect.w * 100).toFixed(1) : (P.logo && P.logo.size) || 12, opacity: r.rect ? 1 : (P.logo && P.logo.opacity) ?? 0.85, rect: r.rect, keyed: r.keyed };
    sel = null; changed();
    toast(r.keyed ? (r.rect ? '已自動藍幕去背，並放在原圖設計的位置。可以在「專案設定 → Logo」微調' : '已自動去掉背景色，設為整支影片的浮水印') : '已設為整支影片的浮水印，可以在右邊「專案設定」調整位置和大小', 5000);
  } catch (e) { console.warn(e); toast('這張圖片讀不出來'); }
}
keyOutBackground.hasAlpha = c => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 4 * 7) if (d[i] < 250) return true; return false; };
let logoJob = 0;
async function rekeyLogo() {
  if (!P.logo || !P.logo.raw) return;
  const job = ++logoJob, raw = await rawCanvasOf(P.logo);
  if (job !== logoJob) return;
  const r = processLogo(raw, P.logo.key);
  const wasOrig = P.logo.pos === 'orig';
  P.logo.img = r.img; P.logo.keyed = r.keyed; P.logo.rect = r.rect || (wasOrig ? P.logo.rect : null);
  if (wasOrig && r.rect) P.logo.size = +(r.rect.w * 100).toFixed(1);
  if (!P.logo.rect && P.logo.pos === 'orig') P.logo.pos = 'tl';
  const th = document.getElementById('lgThumb'); if (th) th.src = r.img;
  changed();
}
/* ---------- 章節標記 ---------- */
function addMarker() {
  if (playing) pause();
  if (!P.main.length) return toast('時間軸是空的');
  const it = P.main[itemAt(P.t)];
  commit();
  const m = { id: uid(), name: '章節 ' + ((P.markers || []).length + 1) };
  if (it.type === 'clip') { m.aid = it.assetId; m.src = srcAt(it, P.t); } else { m.iid = it.id; m.off = P.t - it._s; }
  P.markers = P.markers || []; P.markers.push(m);
  select({ kind: 'mk', id: m.id }, true); changed();
  if (matchMedia('(max-width:900px)').matches) switchTab('props');
  setTimeout(() => { const el = inspectorHost().querySelector('#mkName'); if (el && !matchMedia('(max-width:900px)').matches) { el.focus(); el.select(); } }, 40);
}
function markerInspector(box, mk) {
  const t = (tlMarkers().find(x => x.id === mk.id) || {}).t;
  box.innerHTML = `<h2>章節標記</h2><p class="sub">${t != null ? '在 ' + fmtTC(t) : '這個位置已經被剪掉了'}</p>
    <label>章節名稱</label><input id="mkName" value="${esc(mk.name)}">
    <p class="hint">按上方「章節」可以產生 YouTube 章節時間碼。文字頁的標題也會自動變成章節。</p>
    <div class="row wrap"><button class="btn sm" id="mkGo">跳到這裡</button><button class="btn sm danger" id="mkDel">刪除</button></div>`;
  const inp = box.querySelector('#mkName');
  inp.onfocus = beginEdit; inp.onblur = endEdit; inp.oninput = () => { mk.name = inp.value; mkCache = null; renderRuler(); scheduleSave(); };
  box.querySelector('#mkGo').onclick = () => t != null && setTime(t, true);
  box.querySelector('#mkDel').onclick = deleteSel;
}
const fmtYT = (t, hours) => { t = Math.floor(t); const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), x = t % 60, p = n => String(n).padStart(2, '0'); return hours ? h + ':' + p(m) + ':' + p(x) : p(m) + ':' + p(x); };
function chapterList() {
  const list = [];
  for (const it of P.main) if (it.type === 'title') list.push({ t: it._s, name: (it.text || '').split('\n').map(x => x.trim()).filter(Boolean).join(' ') || '章節' });
  for (const m of tlMarkers()) list.push({ t: m.t, name: m.name.trim() || '章節' });
  list.sort((a, b) => a.t - b.t);
  const out = [];
  for (const c of list) if (!out.length || c.t - out[out.length - 1].t >= 1) out.push(c);
  if (!out.length || out[0].t > 0.5) out.unshift({ t: 0, name: '開場' }); else out[0].t = 0;
  return out;
}
function openChapters() {
  if (!P.main.length) return toast('時間軸是空的');
  const list = chapterList(), hours = total >= 3600;
  $('chapList').innerHTML = '';
  $('chapText').value = list.map(c => fmtYT(c.t, hours) + ' ' + c.name).join('\n');
  const warn = [];
  if (list.length < 3) warn.push('YouTube 需要至少 3 個章節才會顯示。可以在時間軸按「⚑ 章節標記」或插入文字頁來增加。');
  list.forEach((c, k) => { const end = k + 1 < list.length ? list[k + 1].t : total; if (end - c.t < 10) warn.push('「' + c.name + '」不到 10 秒，YouTube 規定每個章節至少 10 秒。'); });
  $('chapWarn').textContent = warn.join(' '); $('chapWarn').className = 'hint' + (warn.length ? ' warn' : '');
  $('chapDlg').showModal();
}
$('chapBtn').onclick = () => { if (playing) pause(); openChapters(); };
$('chapClose').onclick = () => $('chapDlg').close();
$('chapCopy').onclick = async () => { const v = $('chapText').value; try { await navigator.clipboard.writeText(v); toast('已複製，貼到 YouTube 說明欄就好'); } catch (e) { $('chapText').select(); try { document.execCommand('copy'); toast('已複製'); } catch (x) { toast('請手動選取文字複製'); } } };
$('markBtn').onclick = addMarker;

/* ---------- 擷取封面 ---------- */
function coverSize(L) { const [w, h] = dims(), s = L / Math.max(w, h); return [even(w * s), even(h * s)]; }
function renderCover(canvas, L) {
  const [W, H] = coverSize(L); canvas.width = W; canvas.height = H;
  const g = canvas.getContext('2d');
  renderFrame(g, W, H, { subs: $('coverSubs').checked, overlays: $('coverOv').checked });
  const text = $('coverText').value.trim();
  if (text) {
    const col = $('coverColor').value;
    drawOverlay(g, { text, style: 'big', anim: 'none', font: 'Noto Sans TC', bold: true, size: 8, color: col, outline: col === '#1b1b1b' ? '#ffffff' : '#000000', x: 0.5, y: +$('coverPos').value, dur: 10 }, W, H, 1);
  }
}
function drawCoverPreview() { renderCover($('coverPrev'), 960); }
$('coverBtn').onclick = () => { if (playing) pause(); if (!P.main.length) return toast('時間軸是空的'); $('coverDlg').showModal(); drawCoverPreview(); };
['coverText', 'coverPos', 'coverColor', 'coverSubs', 'coverOv'].forEach(id => $(id).addEventListener('input', () => { needFont(fontCss('Noto Sans TC', true, 40), $('coverText').value); drawCoverPreview(); }));
$('coverClose').onclick = () => $('coverDlg').close();
$('coverSave').onclick = async () => {
  await ensureFonts([[fontCss('Noto Sans TC', true, 40), $('coverText').value]]);
  const c = document.createElement('canvas'); renderCover(c, +$('coverSize').value);
  const png = $('coverFmt').value === 'png';
  const blob = await new Promise(r => c.toBlob(r, png ? 'image/png' : 'image/jpeg', 0.92));
  if (blob && await download(safeName(P.name) + '_封面.' + (png ? 'png' : 'jpg'), blob)) toast('封面已下載');
};

function musicInspector(box, m) {
  const a = asset(m.assetId) || {};
  const sl = (id, label, min, max, step, val) => `<label>${label} <b id="${id}V" style="float:right;color:var(--ink);font-weight:500"></b></label><input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${val}">`;
  box.innerHTML = `<h2>背景音樂</h2><p class="sub">${esc(a.name || '')}</p>
    <dl class="kv"><dt>從</dt><dd>${fmtTC(m.start)}</dd><dt>到</dt><dd>${fmtTC(musicEnd(m))}</dd><dt>歌曲長度</dt><dd>${fmtTC(m.out - m.in)}</dd></dl>
    ${sl('mV', '音量', 0, 150, 1, Math.round((m.volume ?? 0.5) * 100))}
    <label class="chk"><input type="checkbox" id="mD" ${m.duck !== false ? 'checked' : ''}> 有人說話時自動變小聲</label>
    <div id="mDBox" ${m.duck === false ? 'hidden' : ''}>${sl('mDL', '說話時降到', 0, 80, 1, Math.round((m.duckLevel ?? 0.25) * 100))}</div>
    <div class="grid2"><label>淡入（秒）<input type="number" id="mFi" min="0" max="15" step="0.5" value="${m.fadeIn ?? 2}"></label><label>淡出（秒）<input type="number" id="mFo" min="0" max="15" step="0.5" value="${m.fadeOut ?? 3}"></label></div>
    <div class="row wrap" style="margin-top:10px"><button class="btn sm" id="mFill">延長到影片結尾</button><button class="btn sm" id="mHere">移到播放頭</button><button class="btn sm danger" id="mDel">刪除</button></div>
    <p class="hint">拖曳音樂可以移動位置；拉右邊邊緣可以延長，歌曲比較短時會自動重複播放。${envReady(a) ? '' : ''}</p>`;
  const $b = q => box.querySelector(q);
  bindRange($b('#mV'), v => m.volume = v / 100, false, $b('#mVV'), pct);
  bindRange($b('#mDL'), v => m.duckLevel = v / 100, false, $b('#mDLV'), pct);
  $b('#mD').onchange = e => { commit(); m.duck = e.target.checked; renderInspector.force = true; changed(); };
  const num = (id, key) => $b(id).onchange = e => { commit(); m[key] = clamp(parseFloat(e.target.value) || 0, 0, 15); changed(); };
  num('#mFi', 'fadeIn'); num('#mFo', 'fadeOut');
  $b('#mFill').onclick = () => { if (total <= m.start) return toast('音樂在影片結尾之後'); commit(); m.dur = total - m.start; renderInspector.force = true; changed(); };
  $b('#mHere').onclick = () => { commit(); m.start = P.t; renderInspector.force = true; changed(); };
  $b('#mDel').onclick = deleteSel;
}
function addMusic(a) {
  if (!a.duration) return;
  commit();
  const start = P.main.length && P.t < total - 1 ? P.t : 0;
  const len = total > start ? total - start : a.duration;
  const m = { id: uid(), assetId: a.id, start, in: 0, out: a.duration, dur: len || a.duration, volume: 0.35, duck: true, duckLevel: 0.25, fadeIn: 2, fadeOut: 3 };
  P.music.push(m); select({ kind: 'music', id: m.id }, true); changed();
  toast(len > a.duration + 0.5 ? '已加入背景音樂，歌比影片短，會自動重複播放' : '已加入背景音樂');
  if (matchMedia('(max-width:900px)').matches) switchTab('props');
}
function titleInspector(box, it) {
  const sw = ['#ffffff', '#1f1b16', '#f0a64a', '#e9d8b7', '#2d6a4c', '#7c5ea8', '#c4453a', '#000000'];
  box.innerHTML = `<h2>文字頁</h2><p class="sub">片頭、片尾、章節標題</p>
    <label>文字（可以換行）</label><textarea id="tText" rows="3">${esc(it.text || '')}</textarea>
    <label>字型</label><select id="tFont">${FONTS.map(f => `<option value="${f.id}" ${f.id === it.font ? 'selected' : ''} style="font-family:'${f.id}'">${f.name}</option>`).join('')}</select>
    <label class="chk"><input type="checkbox" id="tBold" ${it.bold !== false ? 'checked' : ''}> 粗體</label>
    ${sizeHtml('tSize', '字的大小', it.size || 9, 3, 22)}
    <label>字的顏色</label><div class="colors" id="tColor">${sw.map(c => `<button style="background:${c}" data-c="${c}" aria-label="${c}" aria-pressed="${c === it.color}"></button>`).join('')}<input type="color" value="${it.color}" aria-label="自訂顏色"></div>
    <label>背景顏色</label><div class="colors" id="tBg">${sw.map(c => `<button style="background:${c}" data-c="${c}" aria-label="${c}" aria-pressed="${c === it.bg}"></button>`).join('')}<input type="color" value="${it.bg}" aria-label="自訂背景顏色"></div>
    <label>顯示幾秒</label><input type="number" id="tDur" min="0.3" max="600" step="0.5" value="${+itemDur(it).toFixed(2)}">
    <div class="row wrap" style="margin-top:12px"><button class="btn sm" id="tDup">複製一份</button><button class="btn sm danger" id="tDel">刪除</button></div>`;
  const live = (fn) => { fn(); total = layout(); renderTimeline(); if (!playing) draw(); scheduleSave(); };
  const ta = box.querySelector('#tText');
  ta.onfocus = beginEdit; ta.onblur = () => { endEdit(); };
  ta.oninput = () => live(() => it.text = ta.value);
  box.querySelector('#tFont').onchange = e => { commit(); it.font = e.target.value; changed(); };
  box.querySelector('#tBold').onchange = e => { commit(); it.bold = e.target.checked; changed(); };
  bindSize(box, 'tSize', v => { it.size = v; stills.clear(); });
  const colorPick = (id, key) => {
    const g = box.querySelector(id);
    g.querySelectorAll('button').forEach(b => b.onclick = () => { commit(); it[key] = b.dataset.c; renderInspector.force = true; changed(); });
    const ci = g.querySelector('input'); ci.onfocus = beginEdit; ci.oninput = () => live(() => it[key] = ci.value); ci.onchange = () => { endEdit(); renderInspector.force = true; renderInspector(); };
  };
  colorPick('#tColor', 'color'); colorPick('#tBg', 'bg');
  const du = box.querySelector('#tDur'); du.onchange = () => { const v = parseFloat(du.value); if (v > 0) { commit(); it.dur = clamp(v, 0.3, 3600); renderInspector.force = true; changed(); } };
  box.querySelector('#tDel').onclick = deleteSel;
  box.querySelector('#tDup').onclick = () => { commit(); const b = { ...it, id: uid(), trans: null }; P.main.splice(P.main.indexOf(it) + 1, 0, b); select({ kind: 'item', id: b.id }, true); changed(); };
}
function subInspector(box) {
  const a = asset(sel.aid), s = a && a.subs && a.subs.find(x => x.id === sel.sid);
  const it = P.main.find(x => x.id === sel.iid);
  if (!s || !it) { sel = null; return projectInspector(box); }
  const toTl = st => tlOf(it, st);
  box.innerHTML = `<h2>字幕</h2><p class="sub">${esc(a.name)}</p>
    <label>文字</label><textarea id="sText" rows="2">${esc(s.text)}</textarea>
    <label>開始</label><div class="nudge"><button class="btn sm" data-k="start" data-d="-0.1">−0.1</button><span>${fmtTC(toTl(s.start))}</span><button class="btn sm" data-k="start" data-d="0.1">+0.1</button><button class="btn sm" data-k="start" data-ph="1">設在播放頭</button></div>
    <label>結束</label><div class="nudge"><button class="btn sm" data-k="end" data-d="-0.1">−0.1</button><span>${fmtTC(toTl(s.end))}</span><button class="btn sm" data-k="end" data-d="0.1">+0.1</button><button class="btn sm" data-k="end" data-ph="1">設在播放頭</button></div>
    <div class="row wrap" style="margin-top:12px"><button class="btn sm" id="sSplit">在播放頭拆成兩句</button><button class="btn sm danger" id="sDel">刪除這句字幕</button></div>
    <button class="btn sm danger" id="sCut" style="margin-top:6px">刪掉這句（影片一起刪）</button>
    <p class="hint">字幕跟著原始影片走：剪掉或移動片段，字幕會自動對齊。</p>`;
  const ta = box.querySelector('#sText');
  ta.onfocus = beginEdit; ta.onblur = endEdit;
  ta.oninput = () => { s.text = ta.value; subsCache = null; renderSubBlocks(); if (!playing) draw(); syncSubRow(s); scheduleSave(); };
  box.querySelectorAll('.nudge button').forEach(b => b.onclick = () => {
    commit(); const k = b.dataset.k;
    let v = b.dataset.ph ? srcAt(it, P.t) : s[k] + parseFloat(b.dataset.d);
    if (k === 'start') s.start = clamp(v, 0, s.end - 0.1); else s.end = Math.max(s.start + 0.1, v);
    a.subs.sort((x, y) => x.start - y.start); renderInspector.force = true; changed();
  });
  box.querySelector('#sDel').onclick = deleteSel;
  box.querySelector('#sCut').onclick = () => { const t = tlSubs().find(x => x.sid === s.id && x.iid === it.id); if (!t) return; if (playing) pause(); commit(); cutRanges([[t.s, t.e]]); sel = null; P.t = Math.min(t.s, total); changed(); toast('已刪掉這句和對應的影片'); };
  box.querySelector('#sSplit').onclick = () => {
    const at = srcAt(it, P.t); if (at <= s.start + 0.1 || at >= s.end - 0.1) return toast('請先把播放頭移到這句字幕中間');
    commit(); const cs = [...s.text], cut = Math.max(1, Math.round(cs.length * (at - s.start) / (s.end - s.start)));
    const b = { id: uid(), start: at, end: s.end, text: cs.slice(cut).join('') }; s.end = at; s.text = cs.slice(0, cut).join('');
    a.subs.splice(a.subs.indexOf(s) + 1, 0, b); renderInspector.force = true; changed();
  };
}

/* =========================================================
   字幕清單
   ========================================================= */
let subRowsKey = '', restoringFocus = false;
function renderSubList(onlyMarks) {
  const list = tlSubs(), q = $('subSearch').value.trim();
  $('subCount').textContent = list.length ? '共 ' + list.length + ' 句' + (q ? '（篩選中）' : '') : '還沒有字幕。到「素材」按「自動產生字幕」，或按「＋ 新增字幕」自己打。';
  const key = list.map(s => s.sid + s.iid).join(',') + '|' + q + '|' + textMode + '|' + tlIssues().length;
  const ol = $('subList');
  if (onlyMarks && key === subRowsKey) { markSubRows(); return; }
  subRowsKey = key;
  // 重畫清單時記住正在改的那一句和游標位置，不然改字改到一半會跳掉
  const ae = document.activeElement, pane = document.querySelector('[data-pane=subs]');
  const fk = ae && ol.contains(ae) && ae.matches('textarea') ? ae.closest('li').dataset.k : null, fs = fk != null ? ae.selectionStart : 0, fe = fk != null ? ae.selectionEnd : 0, keepTop = pane ? pane.scrollTop : 0;
  restoringFocus = true; ol.textContent = ''; restoringFocus = false;
  const frag = document.createDocumentFragment();
  list.forEach((s, k) => {
    if (q && !s.text.includes(q)) return;
    const li = document.createElement('li'); li.dataset.k = k; li.dataset.sid = s.sid; li.dataset.iid = s.iid;
    const key = s.sid + '|' + s.iid;
    li.innerHTML = `${textMode ? `<input type="checkbox" class="pick" aria-label="勾選" ${picked.has(key) ? 'checked' : ''}>` : ''}<span class="n" aria-label="第 ${k + 1} 句">${k + 1}</span><button class="t" title="跳到這裡">${fmtShort(s.s)}</button><textarea rows="1" aria-label="字幕文字">${esc(s.text)}</textarea>`;
    if (textMode) li.classList.add('tm');
    { const r = issuesOf(asset(s.aid)), why = r && r.bad.get(s.sid); if (why) { li.classList.add('warn'); li.title = '⚠ ' + why; } }
    frag.append(li);
  });
  ol.append(frag); markSubRows(); fitSubRows(); if (rng) markRange();
  if (fk != null) { const t = ol.querySelector(`li[data-k="${fk}"] textarea`); if (t) { restoringFocus = true; t.focus({ preventScroll: true }); try { t.setSelectionRange(fs, fe); } catch (e) {} restoringFocus = false; } if (pane) pane.scrollTop = keepTop; } lastHi = null; { const si = subAt(list, P.t); highlightSub(si >= 0 ? list[si] : null); }
}
// 字幕框自動長高，長句子會換行，不會被切掉
// 新的 Chrome 會自己依內容長高（field-sizing），不用一行一行量，幾千句也很快
const autoSizeCSS = CSS.supports && CSS.supports('field-sizing', 'content');
function fitSubRows(only) {
  if (autoSizeCSS) return;
  const list = only ? [only] : [...document.querySelectorAll('#subList textarea')];
  for (const t of list) t.style.height = 'auto';           // 先全部寫
  const hs = list.map(t => t.scrollHeight);                 // 再一次全部讀
  list.forEach((t, i) => t.style.height = hs[i] + 'px');    // 最後寫回，避免一直重排
}
function markSubRows() {
  document.querySelectorAll('#subList li.sel').forEach(li => li.classList.remove('sel'));
  if (sel && sel.kind === 'sub') { const li = document.querySelector(`#subList li[data-sid="${sel.sid}"][data-iid="${sel.iid}"]`); if (li) li.classList.add('sel'); }
}
let lastHi = null;
function highlightSub(s) {
  const key = s ? s.sid + '|' + s.iid : null; if (key === lastHi) return; lastHi = key;
  document.querySelectorAll('#subList li.cur').forEach(li => li.classList.remove('cur'));
  if (!s) return;
  const li = document.querySelector(`#subList li[data-sid="${s.sid}"][data-iid="${s.iid}"]`);
  if (!li) return;
  li.classList.add('cur');
  // 正在播放的那一行捲到清單中間；正在改字的時候不要亂跳
  const pane = document.querySelector('[data-pane=subs]');
  if (!$('subFollow').checked || pane.hidden || (document.activeElement && $('subList').contains(document.activeElement) && document.activeElement.matches('textarea'))) return;
  let sc = li.parentElement; while (sc && sc !== document.body) { const o = getComputedStyle(sc).overflowY; if ((o === 'auto' || o === 'scroll') && sc.scrollHeight > sc.clientHeight) break; sc = sc.parentElement; }
  if (!sc || sc === document.body) { li.scrollIntoView({ block: 'center', behavior: playing ? 'smooth' : 'auto' }); return; }
  const r = li.getBoundingClientRect(), cr = sc.getBoundingClientRect();
  const target = sc.scrollTop + (r.top - cr.top) - (sc.clientHeight / 2 - r.height / 2);
  sc.scrollTo({ top: Math.max(0, target), behavior: playing ? 'smooth' : 'auto' });
}
function syncSubRow(s) { document.querySelectorAll(`#subList li[data-sid="${s.id}"] textarea`).forEach(i => { if (i !== document.activeElement) { i.value = s.text; fitSubRows(i); } }); }
let textMode = false; const picked = new Set();
function updatePicked() { $('teCount').textContent = picked.size ? '已勾選 ' + picked.size + ' 句' : '勾選要刪掉的句子（可以先搜尋）'; $('teCut').disabled = !picked.size; }
$('textEdit').onchange = e => { textMode = e.target.checked; picked.clear(); $('textEditBar').hidden = !textMode; updatePicked(); renderSubList(); };
$('teClear').onclick = () => { picked.clear(); updatePicked(); renderSubList(); subRowsKey = ''; renderSubList(); };
$('teCut').onclick = () => {
  const ranges = tlSubs().filter(s => picked.has(s.sid + '|' + s.iid)).map(s => [s.s, s.e]);
  if (!ranges.length) return;
  if (playing) pause();
  commit(); const removed = cutRanges(ranges); picked.clear(); updatePicked(); sel = null; subRowsKey = ''; changed();
  toast('已刪掉 ' + ranges.length + ' 句和對應的影片，共 ' + fmtDur(removed));
};
$('subList').addEventListener('change', e => {
  if (!e.target.classList.contains('pick')) return;
  const s = tlSubs()[+e.target.closest('li').dataset.k]; if (!s) return;
  const key = s.sid + '|' + s.iid; e.target.checked ? picked.add(key) : picked.delete(key); updatePicked();
});
$('subList').addEventListener('click', e => {
  if (e.target.classList.contains('pick')) return;
  const li = e.target.closest('li'); if (!li) return; const s = tlSubs()[+li.dataset.k]; if (!s) return;
  if (e.shiftKey && sel && sel.kind === 'sub' && !(sel.sid === s.sid && sel.iid === s.iid)) { e.preventDefault(); if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); setRange(s); return; }
  if (e.target.classList.contains('t')) { setTime(s.s + 0.001, true); }
  select({ kind: 'sub', aid: s.aid, sid: s.sid, iid: s.iid }, true); renderTimeline(); renderInspector(); markSubRows();
  if (!playing && !e.target.matches('input,textarea')) setTime(s.s + 0.001, true);
});
$('subList').addEventListener('focusin', e => { if (restoringFocus) return; if (e.target.matches('textarea')) { beginEdit(); const s = tlSubs()[+e.target.closest('li').dataset.k]; if (s && !playing) setTime(s.s + 0.001, true); } });
$('subList').addEventListener('focusout', e => { if (e.target.matches('textarea') && !restoringFocus && pendingSnap) setTimeout(() => { if (pendingSnap) endEdit(); }, 0); }); // 等焦點移到下一句再存，避免清單重畫把游標弄丟
$('subList').addEventListener('input', e => {
  if (e.target.classList.contains('pick')) return;
  const li = e.target.closest('li'), s = tlSubs()[+li.dataset.k]; if (!s) return;
  const a = asset(s.aid), o = a.subs.find(x => x.id === s.sid); if (!o) return;
  o.text = e.target.value.replace(/\n/g, ' '); s.text = o.text; markOk(s.aid, s.sid); li.classList.remove('warn'); li.title = ''; fitSubRows(e.target); renderSubBlocks(); if (!playing) draw(); scheduleSave();
});
// 注音、拼音選字中（輸入法組字）不要攔截方向鍵、Enter、Backspace
let imeBusy = false, imeT = 0;
$('subList').addEventListener('compositionstart', () => { imeBusy = true; clearTimeout(imeT); });
$('subList').addEventListener('compositionend', () => { clearTimeout(imeT); imeT = setTimeout(() => imeBusy = false, 80); }); // Safari 會在組字結束後馬上補送一個 Enter
$('subList').addEventListener('keydown', e => {
  if (e.isComposing || e.keyCode === 229 || imeBusy) return;
  const ta = e.target; if (!ta.matches || !ta.matches('textarea')) return;
  const k = +ta.closest('li').dataset.k;
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); endEdit(); splitSub(k, ta.selectionStart); return; }
  if (e.key === 'Backspace' && ta.selectionStart === 0 && ta.selectionEnd === 0 && k > 0) { e.preventDefault(); endEdit(); mergeSub(k, -1); return; }
  if (e.key === 'Delete' && ta.selectionStart === ta.value.length && ta.selectionEnd === ta.value.length) { e.preventDefault(); endEdit(); mergeSub(k, 1); return; }
  if (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const li = e.target.closest('li'), nx = e.key === 'ArrowUp' ? li.previousElementSibling : li.nextElementSibling;
    if (e.key === 'Enter') e.preventDefault();
    if (nx) { e.preventDefault(); nx.querySelector('textarea').focus(); }
  }
});
$('subSearch').oninput = () => renderSubList();
document.addEventListener('keydown', e => { if (e.key === 'Escape' && rng) { rng = null; markRange(); } });
$('chkNext').onclick = () => gotoIssue(1);
$('chkPrev').onclick = () => gotoIssue(-1);
$('chkOk').onclick = issueOk;
$('chkFill').onclick = fillGaps;
$('subRedo').onclick = () => { if (!rangeList() && subFocusK >= 0) { const s = tlSubs()[subFocusK]; if (s) sel = { kind: 'sub', aid: s.aid, sid: s.sid, iid: s.iid }; } reRecognize(); };
$('subCheck').onclick = checkSubs;
/* ---------- 合併／分開字幕 ---------- */
let subFocusK = -1;
const subRef = k => { const s = tlSubs()[k]; if (!s) return null; const a = asset(s.aid); const i = a && a.subs ? a.subs.findIndex(x => x.id === s.sid) : -1; return i < 0 ? null : { s, a, i, o: a.subs[i] }; };
const joinText = (x, y) => { x = x.trimEnd(); y = y.trimStart(); return /[A-Za-z0-9.,!?]$/.test(x) && /^[A-Za-z0-9]/.test(y) ? x + ' ' + y : x + y; };
function afterSubEdit(focusK, caret) {
  subsCache = null; subRowsKey = ''; renderSubList(); renderSubBlocks(); changed(); if (!playing) draw();
  const li = document.querySelector(`#subList li[data-k="${focusK}"]`), ta = li && li.querySelector('textarea');
  if (ta) { ta.focus(); if (caret != null) ta.setSelectionRange(caret, caret); }
}
function mergeSub(k, dir) {
  const A = subRef(dir < 0 ? k - 1 : k), B = subRef(dir < 0 ? k : k + 1);
  if (!A || !B) return toast(dir < 0 ? '這是第一句，上面沒有可以合併的' : '這是最後一句，下面沒有可以合併的');
  if (A.a.id !== B.a.id || B.i !== A.i + 1) return toast('這兩句在不同的影片片段，沒辦法合併');
  commit();
  const caret = A.o.text.trimEnd().length;
  A.o.text = joinText(A.o.text, B.o.text); A.o.end = Math.max(A.o.end, B.o.end); A.a.subs.splice(B.i, 1);
  afterSubEdit(dir < 0 ? k - 1 : k, caret); toast('已合併成一句');
}
function splitSub(k, pos) {
  const R = subRef(k); if (!R) return;
  const txt = R.o.text, a = txt.slice(0, pos).trimEnd(), b = txt.slice(pos).trimStart();
  if (!a || !b) return toast('把游標放在要分開的字中間，再按「從游標分開」');
  commit();
  const t = R.o.start + (R.o.end - R.o.start) * Math.min(0.95, Math.max(0.05, pos / txt.length)); // 依字數比例分時間
  const nu = { id: uid(), start: t, end: R.o.end, text: b };
  R.o.end = t; R.o.text = a; R.a.subs.splice(R.i + 1, 0, nu);
  afterSubEdit(k + 1, 0); toast('已分成兩句，時間依字數比例分配');
}
$('subList').addEventListener('focusin', e => { if (e.target.matches('textarea')) { subFocusK = +e.target.closest('li').dataset.k; $('subRowTools').hidden = false; } });
$('subList').addEventListener('focusout', e => { setTimeout(() => { const ae = document.activeElement; if (!(ae && ($('subList').contains(ae) || $('subRowTools').contains(ae))) && !rangeList()) $('subRowTools').hidden = true; }, 150); });
$('subRowTools').addEventListener('mousedown', e => e.preventDefault()); // 按按鈕時不要讓文字框失去游標位置
$('subMergeUp').onclick = () => subFocusK >= 0 && mergeSub(subFocusK, -1);
$('subMergeDown').onclick = () => subFocusK >= 0 && mergeSub(subFocusK, 1);
$('subSplit').onclick = () => { const ta = document.activeElement; if (subFocusK >= 0) splitSub(subFocusK, ta && ta.matches('textarea') ? ta.selectionStart : 0); };
menu('subMoreBtn', 'subMore');
$('subInsp').checked = store.get('subInsp', '0') === '1'; document.body.classList.toggle('showinsp', $('subInsp').checked);
$('subInsp').onchange = e => { store.set('subInsp', e.target.checked ? '1' : '0'); document.body.classList.toggle('showinsp', e.target.checked); renderInspector.force = true; renderInspector(); requestAnimationFrame(() => { fitSubRows(); draw(); }); };
// 跳到第幾句：下次打開可以直接接著校稿
$('subGo').onchange = $('subGo').onkeydown = e => {
  if (e.type === 'keydown' && e.key !== 'Enter') return;
  const n = parseInt($('subGo').value), list = tlSubs(); if (!n || !list.length) return;
  const k = Math.max(1, Math.min(list.length, n)) - 1, s = list[k];
  if ($('subSearch').value) { $('subSearch').value = ''; renderSubList(); }
  if (playing) pause();
  setTime(s.s + 0.001, true);
  const li = document.querySelector(`#subList li[data-k="${k}"]`);
  if (li) { li.scrollIntoView({ block: 'center' }); const ta = li.querySelector('textarea'); setTimeout(() => ta && ta.focus(), 50); }
};
$('subAdd').onclick = () => {
  if (!P.main.length) return toast('時間軸是空的');
  const it = P.main[itemAt(P.t)];
  if (it.type !== 'clip') return toast('播放頭在文字頁上，請移到影片片段再新增字幕');
  const a = asset(it.assetId), at = srcAt(it, P.t);
  commit(); if (!a.subs) a.subs = [];
  const nxt = a.subs.find(s => s.start > at);
  const s = { id: uid(), start: at, end: Math.min(at + 2, nxt ? nxt.start : at + 2, it.out), text: '新字幕' };
  if (s.end - s.start < 0.2) s.end = at + 0.5;
  a.subs.push(s); a.subs.sort((x, y) => x.start - y.start);
  if (!a.raw.done) a.raw.done = a.raw.segs.length > 0;
  select({ kind: 'sub', aid: a.id, sid: s.id, iid: it.id }, true); changed();
  setTimeout(() => { const ta = inspectorHost().querySelector('#sText'); if (ta) { ta.focus(); ta.select(); } }, 30);
};
/* ---------- 匯入 SRT ---------- */
function parseSRT(text) {
  const out = [], T = /(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})/;
  const sec = m => (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) + (+m[4].padEnd(3, '0')) / 1000;
  const lines = String(text).replace(/^﻿/, '').replace(/\r/g, '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes('-->')) continue;
    const [l, r] = lines[i].split('-->'), a = l.match(T), b = r && r.match(T); if (!a || !b) continue;
    const txt = []; let j = i + 1;
    while (j < lines.length && lines[j].trim() !== '' && !lines[j].includes('-->')) { txt.push(lines[j]); j++; }
    if (j < lines.length && lines[j].includes('-->') && txt.length && /^\d+$/.test(txt[txt.length - 1].trim())) txt.pop(); // 下一句的序號
    const t = txt.join('\n').replace(/<[^>]+>/g, '').replace(/\{\\[^}]*\}/g, '').trim();
    const s0 = sec(a), e0 = sec(b);
    if (t && e0 > s0) out.push({ start: s0, end: e0, text: t });
    i = j - 1;
  }
  return out.sort((x, y) => x.start - y.start);
}
async function readText(file) {
  const buf = await file.arrayBuffer();
  let t = new TextDecoder('utf-8').decode(buf);
  if (t.includes('�')) { try { const b = new TextDecoder('big5').decode(buf); if (!b.includes('�') || (b.match(/�/g) || []).length < (t.match(/�/g) || []).length) t = b; } catch (e) {} }
  return t;
}
let srtPending = null, srtPreAsset = null;
function pickSrt(aid) { srtPreAsset = aid || null; $('srtFile').click(); }
$('subImp').onclick = () => pickSrt(null);
$('srtFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const list = parseSRT(await readText(f));
  if (!list.length) return toast('這個檔案裡找不到字幕（要是 SRT 或 VTT 格式）');
  srtPending = list;
  const vids2 = P.assets.filter(a => (a.hasVideo || a.hasAudio) && a.duration);
  if (!vids2.length && !P.main.length) return toast('先加入影片，再匯入字幕');
  const last = list[list.length - 1].end;
  $('srtInfo').textContent = '「' + f.name + '」共 ' + list.length + ' 句，最後一句在 ' + fmtTC(last, false) + '。';
  const used = new Set(P.main.filter(i => i.type === 'clip').map(i => i.assetId));
  const guess = srtPreAsset || (vids2.find(a => a.name.replace(/\.[^.]+$/, '') === f.name.replace(/\.(srt|vtt|txt)$/i, '')) || vids2.find(a => used.has(a.id)) || vids2[0] || {}).id;
  $('srtTarget').innerHTML = vids2.map(a => `<option value="a:${a.id}" ${a.id === guess ? 'selected' : ''}>${esc(a.name)}（${fmtDur(a.duration)}）</option>`).join('') +
    (P.main.length ? `<option value="tl">整條剪好的時間軸（從 0:00 開始，剪好的影片做的字幕選這個）</option>` : '');
  $('srtShift').value = 0; updateSrtHint(); $('srtDlg').showModal();
};
function updateSrtHint() {
  const v = $('srtTarget').value;
  $('srtHint').textContent = v === 'tl' ? '字幕時間對照目前時間軸，匯入後會自動分配到每一段影片，之後剪接也會跟著走。' : '字幕稿產生器或原始影片做的 SRT 選這個。字幕會跟著這支影片走，剪掉、移動片段都會自動對齊。';
  $('srtReplace').parentElement.hidden = v === 'tl';
}
$('srtTarget').onchange = updateSrtHint;
$('srtNo').onclick = () => $('srtDlg').close();
$('srtGo').onclick = () => {
  const list = srtPending; if (!list) return;
  const shift = -(parseFloat($('srtShift').value) || 0), v = $('srtTarget').value;
  commit();
  let n = 0;
  if (v.startsWith('a:')) {
    const a = asset(v.slice(2)); if (!a) return;
    const add = list.map(x => ({ id: uid(), start: Math.max(0, x.start + shift), end: Math.max(0.1, x.end + shift), text: x.text })).filter(x => x.end > x.start);
    a.subs = $('srtReplace').checked || !a.subs ? add : [...a.subs, ...add].sort((x, y) => x.start - y.start);
    n = add.length;
  } else {
    // 時間軸時間 → 分配到底下的每一段影片（原始影片時間）
    for (const x of list) {
      const s0 = x.start + shift, e0 = x.end + shift;
      for (const it of P.main) {
        if (it.type !== 'clip') continue;
        const a2 = Math.max(s0, it._s), b2 = Math.min(e0, it._s + itemDur(it)); if (b2 - a2 < 0.05) continue;
        const a = asset(it.assetId); if (!a) continue; a.subs = a.subs || [];
        a.subs.push({ id: uid(), start: srcAt(it, a2), end: srcAt(it, b2), text: x.text }); n++;
      }
    }
    for (const a of P.assets) if (a.subs) a.subs.sort((x, y) => x.start - y.start);
  }
  srtPending = null; $('srtDlg').close(); changed(); switchTab('subs');
  const shown = tlSubs().length;
  toast('已匯入 ' + n + ' 句字幕' + (v.startsWith('a:') && !P.main.some(i => i.assetId === v.slice(2)) ? '（這支影片還沒放到時間軸上，加上去就會看到）' : '，時間軸上目前有 ' + shown + ' 句'), 4000);
};

function srtText() { return F.toSRT(tlSubs().map(s => ({ start: s.s, end: s.e, text: s.text })), 'auto', total); }
async function download(name, blob) {
  // 在 Claude 預覽裡要透過平台下載；正式網址直接下載
  const dl = window.claude && window.claude.use ? await window.claude.use('downloads').catch(() => null) : null;
  if (dl) {
    try { await dl.save({ filename: /\.srt$/i.test(name) ? name + '.txt' : name, data: blob }); return true; }
    catch (e) {
      if (e && e.code === 'declined') return false;
      if (/\.qcut$/i.test(name)) { try { await dl.save({ filename: name + '.json', data: blob }); return true; } catch (e2) {} }
      if (/\.(xml|fcpxml)$/i.test(name)) { try { await dl.save({ filename: name + '.txt', data: blob }); toast('預覽版只能存成 .txt，下載後把檔名最後的 .txt 刪掉就好', 4500); return true; } catch (e2) {} }
      toast('無法下載：' + ((e && (e.message || e.code)) || e)); return false;
    }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); return true;
}
$('subSrt').onclick = () => { if (!tlSubs().length) return toast('還沒有字幕'); download(safeName(P.name) + '.srt', new Blob([srtText()], { type: 'text/plain;charset=utf-8' })); };
const safeName = s => (s || '影片').replace(/[\\/:*?"<>|]+/g, '_').trim() || '影片';

/* =========================================================
   分頁、設定
   ========================================================= */
function switchTab(name) {
  document.querySelectorAll('.tabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === name));
  document.querySelectorAll('.tabpane').forEach(p => p.hidden = p.dataset.pane !== name);
  if (name === 'props') { renderInspector.force = true; renderInspector(); }
  const was = document.body.classList.contains('subsmode');
  document.body.classList.toggle('subsmode', name === 'subs');
  if (name === 'subs') renderSubList(true); // 字幕沒變就不用整個重畫
  if (was !== (name === 'subs')) requestAnimationFrame(() => { window.dispatchEvent(new Event('resize')); draw(); });
}
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => switchTab(b.dataset.tab));
function setEngine(e) { store.set('engine', e); $('engLocal').setAttribute('aria-pressed', e === 'local'); $('engApi').setAttribute('aria-pressed', e === 'api'); $('localBox').hidden = e !== 'local'; $('apiBox').hidden = e !== 'api'; }
$('engLocal').onclick = () => setEngine('local'); $('engApi').onclick = () => setEngine('api');
for (const id of ['model', 'svc', 'apiUrl', 'apiModel', 'apiKey', 'maxLen', 'fillers', 'rules']) {
  const el = $(id), v = store.get(id, null); if (v != null) el.value = v;
  el.addEventListener('change', () => store.set(id, el.value));
}
function fillSvc(force) { const s = SVC[$('svc').value]; if (s && (force || !$('apiUrl').value)) { $('apiUrl').value = s[0]; $('apiModel').value = s[1]; store.set('apiUrl', s[0]); store.set('apiModel', s[1]); } }
$('svc').addEventListener('change', () => fillSvc(true)); fillSvc(false); setEngine(store.get('engine', 'local'));
$('rules').addEventListener('input', buildOpts);
$('applyRulesNow').onclick = async () => {
  const assets = P.assets.filter(a => a.subs && a.subs.length);
  if (!assets.length) return toast('還沒有字幕');
  const o = buildOpts(); if (o.rules.errors.length) return toast('規則有寫錯的地方，先修正再套用');
  let changedN = 0;
  const plan = assets.map(a => a.subs.map(x => applyRulesToText(x.text, o)));
  assets.forEach((a, i) => a.subs.forEach((x, j) => { if (plan[i][j] !== x.text) changedN++; }));
  if (!changedN) return toast('套用後沒有任何字幕需要改');
  if (!await ask('套用規則會改到 ' + changedN + ' 句字幕的文字（時間不會變）。確定嗎？之後可以按「復原」改回來。', '套用')) return;
  commit();
  assets.forEach((a, i) => { a.subs.forEach((x, j) => x.text = plan[i][j]); a.subs = a.subs.filter(x => x.text); });
  subsCache = null; subRowsKey = ''; changed(); renderSubList(); toast('已改好 ' + changedN + ' 句字幕');
};
$('reflow').onclick = async () => {
  const done = P.assets.filter(a => a.raw && a.raw.done && a.raw.segs.length);
  if (!done.length) return toast('還沒有自動產生的字幕');
  if (!await ask('依新規則重新排版 ' + done.length + ' 支影片的字幕？手動改過的字會被覆蓋。')) return;
  commit(); for (const a of done) a.subs = buildSubs(a.raw.segs); changed(); toast('已重新排版');
};
gpuReady.then(g => { $('devInfo').textContent = g ? '已偵測到顯示卡加速（WebGPU）。' : '這個瀏覽器沒有顯示卡加速，本機辨識會很慢。建議用電腦版 Chrome／Edge，或改用雲端。'; if (!g) $('devInfo').classList.add('warn'); });
function bindSubStyle() {
  const st = P.subStyle, box = $('subStyleBox');
  const sw = ['#ffffff', '#ffe14d', '#f0a64a', '#9be7c4', '#1b1b1b'], ow = ['#000000', '#ffffff', '#e8590c', '#2d6a4c', '#3b6fd8'];
  box.innerHTML = `<div class="chips" id="ssPre">${SUB_PRESETS.map(([n], k) => `<button class="chip" data-k="${k}">${n}</button>`).join('')}</div>
    <div class="subtabs" data-local="ss"><button data-s="a">字型大小</button><button data-s="b">顏色外框</button><button data-s="c">底框效果</button><button data-s="d">記住樣式</button></div>
    <div class="sp" data-sub="a"><label>字型</label><select id="ssFont">${FONTS.map(f => `<option value="${f.id}" ${f.id === (st.font || 'Noto Sans TC') ? 'selected' : ''} style="font-family:'${f.id}'">${f.name}</option>`).join('')}</select>
    <label class="chk"><input type="checkbox" id="ssBold" ${st.bold !== false ? 'checked' : ''}> 粗體</label>
    ${sizeHtml('ssSize', '大小', st.size || 5.5, 3, 10)}${slHtml('ssPos', '離底部', 2, 45, 1, st.pos ?? 7)}</div>
    <div class="sp" data-sub="b"><label>字的顏色</label><div class="colors" id="ssCol">${sw.map(c => `<button style="background:${c}" data-c="${c}" aria-label="${c}" aria-pressed="${c === st.color}"></button>`).join('')}<input type="color" value="${st.color || '#ffffff'}" aria-label="自訂顏色"></div>
    <label>外框顏色</label><div class="colors" id="ssOut">${ow.map(c => `<button style="background:${c}" data-c="${c}" aria-label="${c}" aria-pressed="${c === st.outline}"></button>`).join('')}</div>
    ${slHtml('ssOw', '外框粗細', 0, 40, 1, st.outW ?? 18)}</div>
    <div class="sp" data-sub="c"><label>底框</label><div class="chips" id="ssBox">${[['none', '無'], ['dark', '半透明黑底'], ['light', '白底'], ['color', '彩色底']].map(([k, n]) => `<button class="chip" data-k="${k}" aria-pressed="${(st.box || 'none') === k}">${n}</button>`).join('')}</div>
    ${st.box === 'color' ? `<label>底框顏色</label><div class="colors" id="ssBoxC">${['#ffe14d', '#f9d5d3', '#cfe8d5', '#cfe0f7', '#f0a64a', '#1b1b1b'].map(c => `<button style="background:${c}" data-c="${c}" aria-label="${c}" aria-pressed="${c === st.boxColor}"></button>`).join('')}<input type="color" value="${st.boxColor || '#ffe14d'}" aria-label="自訂底框顏色"></div>` : ''}
    <label class="chk"><input type="checkbox" id="ssShadow" ${st.shadow ? 'checked' : ''}> 陰影</label>
    <label>發光</label><div class="colors" id="ssGlow"><button class="chip" data-c="" aria-pressed="${!st.glow}" style="width:auto;padding:0 10px">無</button>${['#36e0ff', '#ff5fa2', '#ffe14d', '#7dffa1'].map(c => `<button style="background:${c}" data-c="${c}" aria-label="${c}" aria-pressed="${c === st.glow}"></button>`).join('')}</div>
    </div>
    <div class="sp" data-sub="d"><div class="notice" style="margin-top:4px"><b>目前設定（可以抄下來）</b><br><span id="ssSum"></span></div>
    <div class="row wrap" style="margin-top:8px"><button class="btn sm" id="ssSaveDef">存成我的預設樣式</button>${localStorage.getItem('vedit.subStyleDefault') ? '<button class="btn sm" id="ssLoadDef">套用我的預設樣式</button>' : ''}</div>
    <p class="hint">存成預設後，之後開的新專案都會自動用這個字幕樣式。</p></div>
    <p class="hint">樣式套用到全部字幕。有些字型只有一種粗細，勾「粗體」不會變粗。</p>`;
  hscroll(box.querySelector('#ssPre')); localSub(box, 'ss');
  const boxName = { none: '無', dark: '半透明黑底', light: '白底', color: '彩色底' };
  const showSum = () => { const f = FONTS.find(x => x.id === (st.font || 'Noto Sans TC')) || FONTS[0];
    $('ssSum').textContent = `字型 ${f.name.replace(/（.*）/, '')}${st.bold !== false && f.w[1] > f.w[0] ? '（粗）' : ''}｜大小 ${Math.round((st.size || 5.5) * PXK)}｜離底部 ${st.pos ?? 7}%｜字色 ${st.color || '#ffffff'}｜外框 ${st.outline || '#000000'}、粗細 ${st.outW ?? 18}｜底框 ${boxName[st.box || 'none']}${st.box === 'color' ? ' ' + (st.boxColor || '') : ''}${st.shadow ? '｜陰影' : ''}${st.glow ? '｜發光 ' + st.glow : ''}`; };
  showSum();
  const $b = q => box.querySelector(q), redo = () => { bindSubStyle(); if (!playing) draw(); };
  $b('#ssPre').querySelectorAll('button').forEach(b => b.onclick = () => { commit(); Object.assign(st, SUB_PRESETS[+b.dataset.k][1]); needFont(fontCss(st.font, st.bold !== false, 40), '字幕預覽'); scheduleSave(); redo(); });
  $b('#ssFont').onchange = e => { commit(); st.font = e.target.value; needFont(fontCss(st.font, st.bold !== false, 40), '字幕預覽'); scheduleSave(); redo(); };
  $b('#ssBold').onchange = e => { commit(); st.bold = e.target.checked; scheduleSave(); redo(); };
  const rng = (id, key, fmt) => { const el = $b('#' + id), lab = $b('#' + id + 'V'); const show = () => lab.textContent = fmt(+el.value); show(); el.onpointerdown = beginEdit; el.onkeydown = beginEdit; el.oninput = () => { st[key] = +el.value; show(); showSum(); if (!playing) draw(); }; el.onchange = () => { endEdit(); }; };
  $b('#ssSaveDef').onclick = () => { const { size, pos, font, bold, color, outline, outW, box, boxColor, shadow, glow } = st; localStorage.setItem('vedit.subStyleDefault', JSON.stringify({ size, pos, font, bold, color, outline, outW, box, boxColor, shadow, glow })); toast('已存成你的預設字幕樣式，新專案會自動套用'); bindSubStyle(); };
  if ($b('#ssLoadDef')) $b('#ssLoadDef').onclick = () => { commit(); Object.assign(st, defaultSubStyle()); scheduleSave(); redo(); toast('已套用你的預設樣式'); };
  bindSize(box, 'ssSize', v => st.size = v, () => showSum()); rng('ssPos', 'pos', v => v + '%'); rng('ssOw', 'outW', v => v);
  const cols = (id, key) => { const g = $b(id); g.querySelectorAll('button').forEach(b => b.onclick = () => { commit(); st[key] = b.dataset.c; scheduleSave(); redo(); }); const ci = g.querySelector('input[type=color]'); if (ci) { ci.onfocus = beginEdit; ci.oninput = () => { st[key] = ci.value; if (!playing) draw(); }; ci.onchange = () => endEdit(); } };
  cols('#ssCol', 'color'); cols('#ssOut', 'outline'); if ($b('#ssBoxC')) cols('#ssBoxC', 'boxColor'); cols('#ssGlow', 'glow');
  $b('#ssShadow').onchange = e => { commit(); st.shadow = e.target.checked; scheduleSave(); redo(); };
  $b('#ssBox').querySelectorAll('button').forEach(b => b.onclick = () => { commit(); st.box = b.dataset.k; scheduleSave(); redo(); });
}
document.querySelectorAll('.subtabs[data-group]').forEach(bar => {
  const g = bar.dataset.group, pane = bar.parentElement;
  const show = k => { bar.querySelectorAll('button').forEach(b => b.setAttribute('aria-selected', b.dataset.s === k)); pane.querySelectorAll(':scope > .sp').forEach(d => d.hidden = d.dataset.sub !== k); store.set('sub_' + g, k); };
  bar.querySelectorAll('button').forEach(b => b.onclick = () => show(b.dataset.s));
  show(store.get('sub_' + g, bar.querySelector('button').dataset.s));
});
function setTheme(t) {
  try { localStorage.setItem('vedit.theme', t); } catch (e) {}
  const eff = t === 'auto' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : t;
  document.documentElement.dataset.theme = eff;
  const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = eff === 'light' ? '#fbf8f2' : '#16130f';
  document.querySelectorAll('#themeSeg button').forEach(b => b.setAttribute('aria-pressed', b.dataset.t === t));
}
document.querySelectorAll('#themeSeg button').forEach(b => b.onclick = () => setTheme(b.dataset.t));
$('backupAskChk').checked = store.get('backupAsk', '1') === '1';
$('backupAskChk').onchange = e => store.set('backupAsk', e.target.checked ? '1' : '0');
setTheme((() => { try { return localStorage.getItem('vedit.theme') || 'dark'; } catch (e) { return 'dark'; } })());
$('projName').onchange = () => { P.name = $('projName').value.trim() || '未命名專案'; scheduleSave(); };

/* =========================================================
   鍵盤
   ========================================================= */
window.addEventListener('keydown', e => {
  if (e.isComposing || e.keyCode === 229) return;
  const typing = e.target.matches('input:not([type=range]):not([type=checkbox]),textarea,select');
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z') { if (typing && e.target.matches('input,textarea')) return; e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && e.key.toLowerCase() === 'y') { if (typing) return; e.preventDefault(); redo(); return; }
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); saveNow(); toast('已儲存'); return; }
  if (mod && !typing && sel && sel.kind === 'sub' && e.key.toLowerCase() === 'c') { e.preventDefault(); copySub(); return; }
  if (mod && !typing && e.key.toLowerCase() === 'v' && subClip) { e.preventDefault(); pasteSubAt(P.t); return; }
  if (mod && !typing && sel && sel.kind === 'sub' && e.key.toLowerCase() === 'd') { e.preventDefault(); dupSub(); return; }
  if (typing || mod || e.altKey || document.querySelector('dialog[open]') || e.target.closest('.menu')) return;
  const fps = 30;
  switch (e.key) {
    case ' ': e.preventDefault(); playing ? pause() : play(); break;
    case 's': case 'S': if (playing) pause(); cutAtPlayhead(); break;
    case 't': case 'T': addTitle(); break;
    case 'x': case 'X': addOverlay(); break;
    case 'm': case 'M': addMarker(); break;
    case 'Delete': case 'Backspace': e.preventDefault(); deleteSel(); break;
    case 'ArrowLeft': e.preventDefault(); if (playing) pause(); setTime(P.t - (e.shiftKey ? 1 : 1 / fps), true); break;
    case 'ArrowRight': e.preventDefault(); if (playing) pause(); setTime(P.t + (e.shiftKey ? 1 : 1 / fps), true); break;
    case 'Home': setTime(0, true); break;
    case 'End': setTime(total, true); break;
    case 'Escape': if ($('viewer').classList.contains('pseudofs')) toggleFull(); else select(null); break;
    case 'f': case 'F': toggleFull(); break;
  }
});

/* =========================================================
   匯出
   ========================================================= */
/* 解析度選項（每種比例四個等級：720／1080／1440／2160） */
function resList(key) {
  const [w, h] = ratioSize(key), long = Math.max(w, h), short = Math.min(w, h);
  const out = [[720, '720p'], [1080, '1080p Full HD'], [1440, '1440p 2K'], [2160, '4K']].map(([sh, n]) => {
    const s = sh / short; const W = even(w * s), H = even(h * s); return [W, H, n + '（' + W + '×' + H + '）'];
  });
  if (key === 'orig') { const [ow, oh] = origSize(), W = even(ow), H = even(oh); if (!out.some(r => r[0] === W && r[1] === H)) out.push([W, H, '原始解析度（' + W + '×' + H + '）']); }
  return out;
}
const QBASE = { std: 8, high: 16, max: 32 }; // 1080p30 H.264 Mbps
const exRatioKey = () => $('exRatio').value === 'proj' ? P.ratio : $('exRatio').value;
const parseTC = v => { const p = String(v).trim().split(':').map(Number); if (p.some(isNaN)) return NaN; return p.reduce((a, x) => a * 60 + x, 0); };
function exRange() {
  const r = $('exRange').value;
  if (r === 'sel') {
    if (sel && sel.kind === 'item') { const it = P.main.find(x => x.id === sel.id); if (it) return [it._s, it._s + itemDur(it)]; }
    if (sel && sel.kind === 'ov') { const o = P.overlays.find(x => x.id === sel.id); if (o) return [clamp(o.start, 0, total), clamp(o.start + o.dur, 0, total)]; }
    if (sel && sel.kind === 'sub') { const s2 = tlSubs().find(x => x.sid === sel.sid && x.iid === sel.iid); if (s2) return [s2.s, s2.e]; }
    return [0, total];
  }
  if (r === 'custom') { const a = parseTC($('exFrom').value), b = parseTC($('exTo').value); if (a >= 0 && b > a) return [clamp(a, 0, total), clamp(b, 0, total)]; return [0, total]; }
  return [0, total];
}
function exOpts() {
  const [w, h] = $('exRes').value.split('x').map(Number), fps = +$('exFps').value, codec = $('exCodec').value;
  let mbps;
  if ($('exQ').value === 'custom') mbps = clamp(+$('exMbps').value || 20, 1, 200);
  else mbps = QBASE[$('exQ').value] * Math.pow((w * h) / (1920 * 1080), 0.85) * (fps > 30 ? 1.5 : 1) * (codec === 'avc' ? 1 : 0.6);
  return { width: w, height: h, fps, codec, bitrate: Math.round(mbps * 1e6), audioBitrate: +$('exAudio').value, burnSubs: $('exBurn').checked, audioOnly: $('exKind').value === 'audio' };
}
function fillResList(keepTier) {
  const key = exRatioKey(), list = resList(key), old = $('exRes').selectedIndex;
  const [pw, ph] = ratioSize(key);
  $('exRes').innerHTML = list.map(([w, h, n]) => `<option value="${w}x${h}">${n}</option>`).join('');
  let idx = list.findIndex(([w, h]) => Math.min(w, h) === Math.min(pw, ph)); if (idx < 0) idx = 1;
  const sv = store.get('exRes_' + key, '');
  if (keepTier != null) idx = Math.min(keepTier, list.length - 1);
  else if (sv && list.some(([w, h]) => w + 'x' + h === sv)) idx = list.findIndex(([w, h]) => w + 'x' + h === sv);
  $('exRes').selectedIndex = idx >= 0 ? idx : Math.min(old, list.length - 1);
  const [ew, eh] = ratioSize(key), [jw, jh] = dims();
  $('exFillWrap').hidden = Math.abs(ew / eh - jw / jh) < 0.01;
}
let codecCheckId = 0;
async function updateExInfo() {
  const audio = $('exKind').value === 'audio';
  $('exVideoBox').hidden = audio; $('exRangeBox').hidden = $('exRange').value !== 'custom';
  $('exMbpsWrap').hidden = $('exQ').value !== 'custom';
  const o = exOpts(), [a, b] = exRange(), len = b - a;
  const id = ++codecCheckId;
  const wav = audio && !(await aacSupported(o.audioBitrate));
  if (id !== codecCheckId) return;
  const size = ((audio ? 0 : o.bitrate) + (wav ? 1536000 : o.audioBitrate)) * len / 8;
  $('exInfo').textContent = '匯出長度 ' + fmtDur(len) + (a > 0 || b < total ? '（' + fmtTC(a, false) + ' → ' + fmtTC(b, false) + '）' : '') + (audio ? '' : ' · 影像約 ' + (o.bitrate / 1e6).toFixed(1) + ' Mbps') + ' · 預估檔案大小約 ' + fmtSize(size);
  $('exGo').disabled = len < 0.1;
  if (audio) { if (!(await aacSupported(o.audioBitrate)) && id === codecCheckId) $('exInfo').textContent += '。這個瀏覽器不支援 AAC，會改存成 WAV（檔案比較大）。'; return; }
  for (const opt of $('exCodec').options) {
    const ok = await codecSupported(opt.value, o.width, o.height, o.bitrate); if (id !== codecCheckId) return;
    opt.disabled = !ok; opt.textContent = opt.textContent.replace(/（這台電腦不支援）$/, '') + (ok ? '' : '（這台電腦不支援）');
  }
  if ($('exCodec').selectedOptions[0].disabled) { const ok = [...$('exCodec').options].find(x => !x.disabled); if (ok) { $('exCodec').value = ok.value; updateExInfo(); return; } else $('exInfo').textContent += '。這台電腦的瀏覽器無法用這個解析度輸出，請選低一點的解析度。'; }
  $('exGo').disabled = len < 0.1 || ![...$('exCodec').options].some(x => !x.disabled);
  if (!(await aacSupported(o.audioBitrate)) && id === codecCheckId) $('exInfo').textContent += '。這個瀏覽器不支援 AAC 聲音，會改用 Opus（電腦、Android、YouTube 都能播，但部分 Apple 裝置不行）。';
}
const PRESETS = {
  yt1080: { kind: 'video', ratio: 'proj', tier: 1, fps: '30', q: 'high', codec: 'avc', audio: '192000' },
  yt4k: { kind: 'video', ratio: 'proj', tier: 3, fps: '30', q: 'high', codec: 'avc', audio: '192000' },
  reels: { kind: 'video', ratio: '9:16', tier: 1, fps: '30', q: 'high', codec: 'avc', audio: '192000', fill: 'blur' },
  igpost: { kind: 'video', ratio: '4:5', tier: 1, fps: '30', q: 'high', codec: 'avc', audio: '192000', fill: 'blur' },
  small: { kind: 'video', ratio: 'proj', tier: 0, fps: '30', q: 'std', codec: 'avc', audio: '128000' },
  audio: { kind: 'audio', audio: '192000' },
};
$('exPre').querySelectorAll('button').forEach(b => b.onclick = () => {
  const p = PRESETS[b.dataset.p]; $('exPre').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b));
  $('exKind').value = p.kind; $('exAudio').value = p.audio;
  if (p.kind === 'video') {
    $('exRatio').value = p.ratio === 'proj' || p.ratio === P.ratio ? 'proj' : p.ratio;
    if (p.fill) $('exFill').value = p.fill;
    fillResList(p.tier); $('exFps').value = p.fps; $('exQ').value = p.q; $('exCodec').value = p.codec;
  }
  updateExInfo();
});
$('exportBtn').onclick = () => {
  if (playing) pause();
  if (!P.main.length) return toast('時間軸是空的，先加入影片');
  const miss = [...P.main.filter(i => i.type === 'clip' || i.type === 'image'), ...P.music].filter(i => !files.has(i.assetId));
  if (miss.length) { toast('有影片需要重新連結，才能匯出'); switchTab('media'); return; }
  $('exRatio').innerHTML = `<option value="proj">跟專案一樣（${ratioLabel(P.ratio)}）</option>` + ['orig', ...Object.keys(RATIOS)].filter(k => k !== P.ratio).map(k => `<option value="${k}">${ratioLabel(k)}</option>`).join('');
  for (const id of ['exFps', 'exQ', 'exMbps', 'exCodec', 'exAudio', 'exFill']) { const v = store.get(id, null); if (v != null) $(id).value = v; }
  $('exKind').value = 'video';
  const hasSel = sel && ['item', 'ov', 'sub'].includes(sel.kind);
  $('exRange').querySelector('option[value=sel]').disabled = !hasSel; $('exRange').value = 'all';
  $('exFrom').value = fmtTC(0, false); $('exTo').value = fmtTC(total, false);
  fillResList();
  $('exPre').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', 'false'));
  $('exBurn').checked = tlSubs().length > 0 && store.get('exBurn', '1') === '1';
  $('exProgress').hidden = true; $('exBackup').hidden = true; $('exGo').hidden = false; $('exCancel').textContent = '取消';
  $('exportForm').querySelectorAll('select,input,button.chip').forEach(el => el.disabled = false);
  $('exBurn').disabled = !tlSubs().length; $('exSrt').disabled = !tlSubs().length;
  $('exRange').querySelector('option[value=sel]').disabled = !hasSel;
  $('exportDlg').showModal(); updateExInfo();
};
$('exRatio').addEventListener('change', () => { fillResList(); updateExInfo(); });
['exRes', 'exFps', 'exQ', 'exMbps', 'exCodec', 'exAudio', 'exFill', 'exKind', 'exRange', 'exFrom', 'exTo'].forEach(id => $(id).addEventListener('change', () => {
  if (['exFps', 'exQ', 'exMbps', 'exCodec', 'exAudio', 'exFill'].includes(id)) store.set(id, $(id).value);
  if (id === 'exRes') store.set('exRes_' + exRatioKey(), $(id).value);
  if (id === 'exRange' && $('exRange').value === 'sel') { const [a, b] = exRange(); $('exFrom').value = fmtTC(a, false); $('exTo').value = fmtTC(b, false); }
  updateExInfo();
}));
$('exBurn').onchange = () => store.set('exBurn', $('exBurn').checked ? '1' : '0');

/* 把時間軸的 [a, b) 範圍整理成要匯出的資料 */
function buildExport(a, b, fill) {
  const items = [];
  for (const it of P.main) {
    const s0 = it._s, e0 = s0 + itemDur(it); if (e0 <= a + 1e-6 || s0 >= b - 1e-6) continue;
    const ns = Math.max(s0, a), ne = Math.min(e0, b), c = JSON.parse(JSON.stringify(it));
    c.start = ns - a; c.dur = ne - ns;
    if (it.type === 'clip') { c.in = it.in + (ns - s0) * sp(it); c.out = it.in + (ne - s0) * sp(it); }
    else { c.tlOff = ns - s0; c.kbDur = itemDur(it); }
    if (ns > s0 + 1e-6) { c.trans = null; c.fadeIn = 0; }
    if (ne < e0 - 1e-6) c.fadeOut = 0;
    if (!items.length && a > 0) c.trans = null;
    if (fill && (c.type === 'clip' || c.type === 'image')) c.tf = { ...(c.tf || {}), fit: fill };
    items.push(c);
  }
  const music = P.music.filter(m => files.has(m.assetId) && musicEnd(m) > a && m.start < b).map(m => ({ ...m, start: m.start - a, dur: Math.min(musicEnd(m), b) - m.start }));
  const overlays = P.overlays.filter(o => o.start < b && o.start + o.dur > a).map(o => ({ ...o, start: o.start - a }));
  const subs = tlSubs().filter(x => x.e > a && x.s < b).map(x => ({ s: Math.max(0, x.s - a), e: Math.min(b, x.e) - a, text: x.text }));
  const dc = duckCurve(), i0 = Math.floor(a * dc.rate), duck = { rate: dc.rate, data: dc.data.subarray(Math.min(i0, dc.data.length - 1)) };
  const logo = getLogoImg();
  return { items, music, overlays, subs, duck, endFade: b >= total - 0.01 ? (P.endFade || 0) : 0, logo: logo && P.logo ? { ...P.logo, img: logo } : null, assets: new Map(P.assets.map(x => [x.id, { id: x.id, file: files.get(x.id) }])) };
}
function srtFor(subs, len) { return F.toSRT(subs.map(x => ({ start: x.s, end: x.e, text: x.text })), 'auto', len); }

let exCtrl = null;
const backupDone = () => { if ($('exBackupNever').checked) { store.set('backupAsk', '0'); $('backupAskChk').checked = false; toast('之後不會再問。想恢復可以到「設定 → 介面」打開'); } $('exBackup').hidden = true; };
$('exBackupYes').onclick = async () => { if (await exportProjectFile()) backupDone(); };
$('exBackupNo').onclick = backupDone;
$('exCancel').onclick = () => { if (exCtrl) exCtrl.abort(); else $('exportDlg').close(); };
$('exportDlg').addEventListener('cancel', e => { if (exCtrl) e.preventDefault(); });
$('exGo').onclick = async () => {
  const o = exOpts(), [a, b] = exRange(), part = a > 0.01 || b < total - 0.01;
  o.subStyle = P.subStyle;
  const base = safeName(P.name) + (part ? '_' + fmtTC(a, false).replace(/:/g, '-') + '_' + fmtTC(b, false).replace(/:/g, '-') : '');
  const aac = o.audioOnly ? await aacSupported(o.audioBitrate) : true;
  const ext = o.audioOnly ? (aac ? 'm4a' : 'wav') : 'mp4';
  o.fileName = base + '.' + ext;
  // 先問存到哪裡（要在按鈕點擊當下問）
  let pre = null;
  if (window.showSaveFilePicker) {
    try {
      const types = { mp4: [{ description: 'MP4 影片', accept: { 'video/mp4': ['.mp4'] } }], m4a: [{ description: 'M4A 聲音', accept: { 'audio/mp4': ['.m4a'] } }], wav: [{ description: 'WAV 聲音', accept: { 'audio/wav': ['.wav'] } }] }[ext];
      const h = await showSaveFilePicker({ suggestedName: o.fileName, types });
      pre = { writable: await h.createWritable() };
    } catch (e) { if (e.name === 'AbortError') return; console.warn('無法直接存檔，改用下載', e); }
  }
  if (!pre && ((o.audioOnly ? 0 : o.bitrate) + o.audioBitrate) * (b - a) / 8 > 1.8e9) {
    if (!await ask('這個環境沒辦法直接存進資料夾，要先把整個檔案放在記憶體再下載。預估檔案很大，可能會失敗。\n建議：在 moloch7.github.io 的正式網址用電腦版 Chrome／Edge 匯出。\n\n還是要試試看嗎？')) return;
  }
  exCtrl = new AbortController();
  $('exportForm').querySelectorAll('select,input,button.chip').forEach(el => el.disabled = true);
  $('exGo').hidden = true; $('exProgress').hidden = false; $('exCancel').textContent = '取消匯出';
  let lock = null; try { lock = await navigator.wakeLock.request('screen'); } catch (e) {}
  const [ew, eh] = ratioSize(exRatioKey()), [jw, jh] = dims();
  const fill = Math.abs(ew / eh - jw / jh) < 0.01 ? null : $('exFill').value;
  const proj = buildExport(a, b, fill);
  try {
    if (!o.audioOnly) {
      $('exStatus').textContent = '準備字型…';
      const fl = [[fontCss(P.subStyle.font || 'Noto Sans TC', P.subStyle.bold !== false, 40), proj.subs.map(x => x.text).join('').slice(0, 20000)]];
      for (const ov of proj.overlays) fl.push([fontCss(ov.font || 'Noto Sans TC', ov.bold !== false, 40), ov.text]);
      for (const it of proj.items) if (it.type === 'title') fl.push([fontCss(it.font, it.bold !== false, 40), it.text]);
      await ensureFonts(fl);
    }
    const res = await exportVideo(proj, o, (p, el, eta, msg) => {
      $('exBar').style.width = (p * 100).toFixed(1) + '%';
      $('exStatus').textContent = msg || ('匯出中 ' + (p * 100).toFixed(1) + '% · 已花 ' + fmtDur(el) + (eta != null ? ' · 大約還要 ' + fmtDur(eta) : '') + '。請保持這個分頁開著。');
    }, exCtrl.signal, pre);
    if (res.blob) { $('exStatus').textContent = '做好了，正在存檔…'; if (!(await download(o.fileName, res.blob))) throw new Error('沒有存檔（你取消了下載）'); }
    if (!o.audioOnly && $('exSrt').checked && proj.subs.length) download(base + '.srt', new Blob([srtFor(proj.subs, b - a)], { type: 'text/plain;charset=utf-8' }));
    $('exStatus').textContent = res.saved === 'disk' ? '完成！已存到你選的資料夾。' : '完成！已下載。';
    if (store.get('backupAsk', '1') === '1') { $('exBackup').hidden = false; $('exBackupNever').checked = false; }
    toast('匯出完成');
  } catch (e) {
    console.error(e);
    $('exStatus').textContent = e.name === 'AbortError' ? '已取消匯出。' + (pre ? '（資料夾裡可能留下沒做完的檔案，可以刪掉）' : '') : '匯出失敗：' + (e.message || e);
  } finally {
    exCtrl = null; try { lock && lock.release(); } catch (e) {}
    $('exCancel').textContent = '關閉';
    $('exportForm').querySelectorAll('select,input,button.chip').forEach(el => el.disabled = false);
  }
};

/* =========================================================
   我的字型（上傳自己的字型檔）
   ========================================================= */
async function registerFont(f) {
  try {
    const ff = new FontFace(f.id, await f.blob.arrayBuffer()); await ff.load(); document.fonts.add(ff);
    if (!FONTS.find(x => x.id === f.id)) FONTS.push({ id: f.id, name: f.name + '（我上傳的）', w: [400, 400], custom: true });
    return true;
  } catch (e) { console.warn('字型載入失敗', e); return false; }
}
async function loadCustomFonts() { const list = (await DB.get('fonts')) || []; for (const f of list) await registerFont(f); renderMyFonts(); }
async function renderMyFonts() {
  const list = (await DB.get('fonts')) || [], box = $('myFonts');
  box.innerHTML = (list.length ? '<ul class="fontlist">' + list.map(f => `<li><span style="font-family:'${esc(f.id)}'">${esc(f.name)}　永字八法 ABC</span><button class="btn sm danger" data-id="${esc(f.id)}">刪除</button></li>`).join('') + '</ul>' : '') +
    `<button class="btn sm" id="fontUp">上傳字型檔（TTF、OTF、WOFF）</button>
    <p class="hint">上傳後，字幕、疊字、文字頁都能選。字型只存在這台電腦的瀏覽器；請確認字型的授權允許用在影片上（免費字型通常會寫「可商用」或 OFL 授權）。</p>`;
  box.querySelector('#fontUp').onclick = () => $('fontFile').click();
  box.querySelectorAll('button[data-id]').forEach(b => b.onclick = async () => {
    if (!await ask('刪除這個字型？用到它的字幕會改回思源黑體。', '刪除')) return;
    const l2 = ((await DB.get('fonts')) || []).filter(x => x.id !== b.dataset.id); await DB.put('fonts', l2);
    const i = FONTS.findIndex(x => x.id === b.dataset.id); if (i >= 0) FONTS.splice(i, 1);
    renderMyFonts(); bindSubStyle(); renderInspector.force = true; renderInspector(); if (!playing) draw();
  });
}
$('fontFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  if (!/\.(ttf|otf|woff2?)$/i.test(f.name)) return toast('請選 TTF、OTF 或 WOFF 字型檔');
  const name = f.name.replace(/\.[^.]+$/, '').replace(/["'\\]/g, '').slice(0, 40) || '我的字型';
  const rec = { id: '我的字型 ' + name, name, blob: f };
  toast('讀取字型中…');
  if (!(await registerFont(rec))) return toast('這個字型檔讀不出來，可能檔案壞了或格式不支援');
  const list = ((await DB.get('fonts')) || []).filter(x => x.id !== rec.id); list.push(rec); await DB.put('fonts', list);
  renderMyFonts(); bindSubStyle(); renderInspector.force = true; renderInspector();
  toast('已加入「' + name + '」，在字型選單最下面');
};

/* =========================================================
   多個專案、匯出／匯入專案檔
   ========================================================= */
const sessionFiles = new Map();
const serialize = () => JSON.parse(JSON.stringify(P, (k, v) => k.startsWith('_') ? undefined : v));
function teardown() {
  if (playing) pause();
  asrQueue.length = 0; if (asrCtrl) asrCtrl.abort(); envQueue.length = 0;
  for (const v of vids.values()) { v.pause(); URL.revokeObjectURL(v.src); } vids.clear();
  for (const e of mvids.values()) { e.pause(); URL.revokeObjectURL(e.src); } mvids.clear();
  bitmaps.clear(); stills.clear(); pvSinks.clear();
  const carry = sessionFiles; // 這次打開網頁期間用過的檔案都記著，切換專案不用重新選
  for (const a of P.assets) { const f = files.get(a.id); if (f) carry.set(a.name + '|' + a.size, [f, handles.get(a.id)]); }
  files.clear(); handles.clear(); undoStack.length = redoStack.length = 0; sel = null;
  return carry;
}
async function openProject(data, carry) {
  P = Object.assign(newProject(), data); if (!P.id) P.id = uid();
  P.music = P.music || []; P.overlays = P.overlays || []; P.markers = P.markers || [];
  for (const a of P.assets) {
    a.raw = a.raw || { segs: [], until: 0, done: false };
    const c = carry && carry.get(a.name + '|' + a.size);
    if (c) { files.set(a.id, c[0]); if (c[1]) { handles.set(a.id, c[1]); DB.put('h:' + a.id, c[1]); } continue; }
    const h = await DB.get('h:' + a.id); if (h) handles.set(a.id, h);
  }
  // 已授權過的捷徑可以直接打開，不用再問
  for (const [id, h] of handles) { if (files.has(id)) continue; try { if ((await h.queryPermission({ mode: 'read' })) === 'granted') files.set(id, await h.getFile()); } catch (e) {} }
  $('projName').value = P.name;
  bindSubStyle(); applyRatio(); total = layout(); autoZoom();
  ensureEnvAll(); refreshRelink(); changed();
  if (missingAssets().length) toast('請在左邊「素材」按「允許讀取」或「選擇影片檔」重新連結影片', 4000);
}
async function switchProject(id) {
  if (id === P.id) { $('projDlg').close(); return; }
  await saveNow(); await flushCloud();
  const data = await DB.get('proj:' + id); if (!data) return toast('找不到這個專案');
  const carry = teardown(); await openProject(data, carry); await saveNow();
  $('projDlg').close(); toast('已開啟「' + P.name + '」');
}
async function createProject() {
  await saveNow(); await flushCloud(); const carry = teardown(); await openProject(newProject(), carry); await saveNow();
  $('projDlg').close(); toast('已開新專案，先從「素材」加入影片'); switchTab('media');
}
/* =========================================================
   工作室範本：存下片頭、片尾、浮水印、調色、轉場、字幕、音樂等設定，
   之後丟新影片進來一鍵完成
   ========================================================= */
const tplGet = async () => (await DB.get('tpls')) || [];
const tplPut = list => DB.put('tpls', list);
const tplFiles = new Map();   // 這次工作階段手動選過的片頭／片尾／音樂檔
let tplSel = null;
const isTitle = it => it && it.type === 'title';
function contentClips() { // 去掉片頭片尾以外的影片段
  return P.main.filter(x => x.type === 'clip' || x.type === 'image');
}
function openTpl(tab) {
  $('tplDlg').showModal(); tplTab(tab || 'use');
}
function tplTab(t) {
  $('tplTabs').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.t === t));
  $('tplUse').hidden = t !== 'use'; $('tplSave').hidden = t !== 'save';
  if (t === 'use') renderTplList(); else renderTplSave();
}
$('tplTabs').onclick = e => { const b = e.target.closest('button'); if (b) tplTab(b.dataset.t); };
$('tplClose').onclick = $('tplClose2').onclick = () => $('tplDlg').close();
$('pmTpl').onclick = () => openTpl('use');
$('emptyTpl').onclick = () => openTpl('use');

/* ---------- 存成範本 ---------- */
function describeEdge(it) {
  if (!it) return '';
  if (isTitle(it)) return '文字頁「' + String(it.text || '').split('\n')[0].slice(0, 16) + '」';
  const a = asset(it.assetId); return (it.type === 'image' ? '圖片「' : '影片「') + (a ? a.name : '') + '」';
}
function renderTplSave() {
  const m = P.main, first = m[0], last = m.length > 1 ? m[m.length - 1] : null;
  const colorFrom = m.find((x, i) => (x.type === 'clip' || x.type === 'image') && x.color && hasColor(x.color) && !(i === 0 && m.length > 1));
  const trFrom = m.find((x, i) => i > 0 && x.trans && x.trans.type !== 'none');
  const mus = P.music[0], ma = mus && asset(mus.assetId);
  const rows = [
    ['intro', first && m.length > 1 ? '片頭：第一段 ' + describeEdge(first) : '', !!first, false],
    ['outro', last ? '片尾：最後一段 ' + describeEdge(last) : '', !!last, false],
    ['logo', P.logo ? '浮水印 Logo' + (P.logo.key && P.logo.key.on ? '（含藍幕去背設定）' : '') : '', !!P.logo, true],
    ['color', colorFrom ? '調色：' + colorDesc(colorFrom.color) : '', !!colorFrom, true],
    ['trans', trFrom ? '影片之間的轉場：' + (TRANSITIONS.find(t => t[0] === trFrom.trans.type) || [, ''])[1] + ' ' + (trFrom.trans.dur || 0.6) + ' 秒' : '', !!trFrom, true],
    ['subs', '字幕樣式，並自動產生字幕', true, true],
    ['music', ma ? '背景音樂「' + ma.name + '」（音量 ' + Math.round((mus.volume ?? 0.35) * 100) + '%）' : '', !!ma, true],
    ['frame', '畫面比例 ' + (P.ratio === 'orig' ? '原比例' : P.ratio) + (P.endFade ? '、結尾淡出 ' + P.endFade + ' 秒' : ''), true, true],
  ];
  $('tplPick').innerHTML = '<label>要存進範本的步驟</label>' + rows.filter(r => r[1]).map(([k, txt, ok, def]) => `<label class="chk tplrow"><input type="checkbox" data-k="${k}" ${ok && (def || (k === 'intro' && isTitle(first)) ) ? 'checked' : ''}> ${esc(txt)}</label>`).join('') +
    '<p class="hint">片頭、片尾如果是影片檔，下次會需要讀取那個檔案（電腦版 Chrome 會記住，可能會問你一次允許）。</p>';
  $('tplName').value = $('tplName').value || (P.name && P.name !== '未命名專案' ? P.name + ' 範本' : '我的工作室範本');
  $('tplSaveGo').onclick = async () => {
    const on = k => { const c = $('tplPick').querySelector(`[data-k=${k}]`); return c && c.checked; };
    const name = $('tplName').value.trim() || '我的工作室範本', id = uid();
    const edge = async (it, key) => {
      if (isTitle(it)) return { kind: 'title', item: { ...JSON.parse(JSON.stringify(it)), id: undefined, trans: it.trans || null } };
      const a = asset(it.assetId); if (!a) return null;
      const h = handles.get(a.id); if (h) await DB.put('tplh:' + id + ':' + key, h);
      return { kind: it.type, name: a.name, size: a.size, item: { ...JSON.parse(JSON.stringify(it)), id: undefined, assetId: undefined } };
    };
    const tpl = { id, name, created: Date.now() };
    if (on('intro')) tpl.intro = await edge(first, 'intro');
    if (on('outro')) tpl.outro = await edge(last, 'outro');
    if (on('logo') && P.logo) tpl.logo = JSON.parse(JSON.stringify(P.logo));
    if (on('color') && colorFrom) tpl.color = { ...colorFrom.color };
    if (on('trans') && trFrom) tpl.trans = { ...trFrom.trans };
    if (on('subs')) { tpl.subStyle = JSON.parse(JSON.stringify(P.subStyle || {})); tpl.autoSubs = true; }
    if (on('music') && ma) { const h = handles.get(ma.id); if (h) await DB.put('tplh:' + id + ':music', h); tpl.music = { name: ma.name, size: ma.size, volume: mus.volume ?? 0.35, duck: mus.duck !== false, duckLevel: mus.duckLevel ?? 0.25, fadeIn: mus.fadeIn ?? 2, fadeOut: mus.fadeOut ?? 3 }; }
    if (on('frame')) { tpl.ratio = P.ratio; tpl.endFade = P.endFade || 0; }
    const list = await tplGet(), i = list.findIndex(x => x.name === name);
    if (i >= 0) { if (!await ask('已經有範本「' + name + '」，要覆蓋嗎？', '覆蓋')) return; list[i] = tpl; } else list.unshift(tpl);
    await tplPut(list); toast('已存成範本「' + name + '」'); tplSel = id; tplTab('use');
  };
}

/* ---------- 用範本 ---------- */
async function edgeFile(tpl, key) {
  if (tplFiles.has(tpl.id + ':' + key)) return tplFiles.get(tpl.id + ':' + key);
  const h = await DB.get('tplh:' + tpl.id + ':' + key); if (!h) return null;
  try { if ((await h.queryPermission({ mode: 'read' })) === 'granted') { const f = await h.getFile(); return [f, h]; } } catch (e) {}
  return null;
}
async function renderTplList() {
  const list = await tplGet(), ul = $('tplList'); ul.textContent = '';
  if (!list.length) { ul.innerHTML = '<li class="hint" style="display:block">還沒有範本。先剪好一支，再到「把目前專案存成範本」。</li>'; $('tplSteps').textContent = ''; $('tplGo').disabled = true; $('tplNote').textContent = ''; return; }
  if (!list.some(t => t.id === tplSel)) tplSel = list[0].id;
  list.forEach(t => {
    const li = document.createElement('li'); li.className = t.id === tplSel ? 'cur' : '';
    li.innerHTML = `<div class="nm">${esc(t.name)}</div><div class="meta">${fmtWhen(t.created)} 建立</div><div class="acts"><button class="btn sm${t.id === tplSel ? ' primary' : ''}" data-a="pick">${t.id === tplSel ? '已選' : '選這個'}</button><button class="btn sm danger" data-a="del">刪除</button></div>`;
    li.querySelector('[data-a=pick]').onclick = () => { tplSel = t.id; renderTplList(); };
    li.querySelector('[data-a=del]').onclick = async () => { if (!await ask('刪除範本「' + t.name + '」？', '刪除')) return; await tplPut(list.filter(x => x.id !== t.id)); for (const k of ['intro', 'outro', 'music']) DB.del('tplh:' + t.id + ':' + k); renderTplList(); };
    ul.append(li);
  });
  const t = list.find(x => x.id === tplSel); renderTplSteps(t);
}
async function renderTplSteps(t) {
  const box = $('tplSteps'), lines = [];
  const need = [];
  for (const [key, lab] of [['intro', '片頭'], ['outro', '片尾'], ['music', '背景音樂']]) {
    const e = t[key]; if (!e) continue;
    if (e.kind === 'title') { lines.push([key, `${lab}：文字頁「${esc(String(e.item.text || '').split('\n')[0].slice(0, 20))}」`]); continue; }
    const got = await edgeFile(t, key), nm = esc(e.name);
    if (got) lines.push([key, `${lab}：${nm} ✓`]);
    else { lines.push([key, `${lab}：${nm} <button class="btn sm" data-need="${key}">找到檔案…</button>`]); need.push(key); }
  }
  if (t.logo) lines.push(['logo', '加上浮水印 Logo']);
  if (t.color) lines.push(['color', '每段影片套用調色（' + esc(colorDesc(t.color)) + '）']);
  if (t.trans) lines.push(['trans', '影片之間加轉場：' + esc((TRANSITIONS.find(x => x[0] === t.trans.type) || [, ''])[1]) + ' ' + (t.trans.dur || 0.6) + ' 秒']);
  if (t.autoSubs) lines.push(['subs', '套用字幕樣式，並自動產生字幕']);
  if (t.ratio) lines.push(['frame', '畫面比例 ' + (t.ratio === 'orig' ? '原比例' : t.ratio) + (t.endFade ? '、結尾淡出 ' + t.endFade + ' 秒' : '')]);
  box.innerHTML = '<label>會自動做的步驟（可以取消勾選）</label>' + lines.map(([k, h]) => `<label class="chk tplrow"><input type="checkbox" data-k="${k}" checked> <span>${h}</span></label>`).join('');
  box.querySelectorAll('[data-need]').forEach(b => b.onclick = async e => {
    e.preventDefault(); const key = b.dataset.need, h = await DB.get('tplh:' + t.id + ':' + key);
    try {
      if (h && (await h.requestPermission({ mode: 'read' })) === 'granted') tplFiles.set(t.id + ':' + key, [await h.getFile(), h]);
      else if (window.showOpenFilePicker) { const [nh] = await showOpenFilePicker({ multiple: false }); tplFiles.set(t.id + ':' + key, [await nh.getFile(), nh]); await DB.put('tplh:' + t.id + ':' + key, nh); }
      else { const inp = document.createElement('input'); inp.type = 'file'; inp.onchange = () => { if (inp.files[0]) { tplFiles.set(t.id + ':' + key, [inp.files[0], null]); renderTplSteps(t); } }; inp.click(); return; }
    } catch (err) { if (err.name !== 'AbortError') toast('沒辦法讀取：' + (err.message || err)); }
    renderTplSteps(t);
  });
  $('tplNote').textContent = need.length ? '有些檔案這次還沒找到，可以先按「找到檔案…」；不找的話那一步會跳過。' : '';
  $('tplGo').disabled = false;
  $('tplGo').onclick = () => tplPickAndRun(t);
}
async function tplPickAndRun(t) {
  const on = k => { const c = $('tplSteps').querySelector(`[data-k=${k}]`); return c ? c.checked : false; };
  const opts = { intro: on('intro'), outro: on('outro'), music: on('music'), logo: on('logo'), color: on('color'), trans: on('trans'), subs: on('subs'), frame: on('frame') };
  let fs = [], hs = null;
  try {
    if (window.showOpenFilePicker) { hs = await showOpenFilePicker({ multiple: true, types: [{ description: '影片或圖片', accept: { 'video/*': ['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.mts'], 'image/*': ['.jpg', '.jpeg', '.png', '.webp'] } }] }); fs = await Promise.all(hs.map(h => h.getFile())); }
    else fs = await new Promise(res => { const inp = document.createElement('input'); inp.type = 'file'; inp.multiple = true; inp.accept = 'video/*,image/*'; inp.onchange = () => res([...inp.files]); inp.click(); });
  } catch (e) { return; }
  if (!fs.length) return;
  $('tplDlg').close();
  await runTemplate(t, opts, fs, hs);
}
async function runTemplate(t, o, fs, hs) {
  // 1. 開新專案
  await saveNow(); await flushCloud(); const carry = teardown();
  const np = newProject(); const d = new Date(), p2 = n => String(n).padStart(2, '0');
  np.name = t.name.replace(/\s*範本$/, '') + ' ' + (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
  await openProject(np, carry); switchTab('media');
  toast('⚡ 範本「' + t.name + '」：正在加入影片…', 4000);
  // 2. 加入影片
  await addFiles(fs, hs);
  const newIds = new Set(P.main.map(x => x.id));
  const done = [];
  // 3. 片頭／片尾
  const addEdge = async (key, atStart) => {
    const e = t[key]; if (!e || !o[key]) return;
    if (e.kind === 'title') { const it = { ...JSON.parse(JSON.stringify(e.item)), id: uid() }; if (atStart) P.main.unshift(it); else P.main.push(it); done.push(key === 'intro' ? '片頭' : '片尾'); return; }
    const got = await edgeFile(t, key); if (!got) return;
    const before = new Set(P.main.map(x => x.id));
    await addFiles([got[0]], got[1] ? [got[1]] : null);
    let it = P.main.find(x => !before.has(x.id));
    if (!it) { const a = P.assets.find(x => x.name === got[0].name && x.size === got[0].size); if (a) { it = { id: uid(), type: a.isImage ? 'image' : 'clip', assetId: a.id, in: 0, out: a.duration, dur: 3 }; } else return; }
    else P.main.splice(P.main.indexOf(it), 1);
    Object.assign(it, { ...e.item, id: it.id, assetId: it.assetId });
    if (it.type === 'clip') { const a = asset(it.assetId); if (a && it.out > a.duration) it.out = a.duration; }
    if (atStart) P.main.unshift(it); else P.main.push(it);
    done.push(key === 'intro' ? '片頭' : '片尾');
  };
  await addEdge('intro', true); await addEdge('outro', false);
  // 4. 浮水印、調色、轉場、畫面
  if (o.logo && t.logo) { P.logo = JSON.parse(JSON.stringify(t.logo)); done.push('浮水印'); }
  if (o.color && t.color) { for (const x of P.main) if (newIds.has(x.id) && (x.type === 'clip' || x.type === 'image')) x.color = { ...t.color }; done.push('調色'); }
  if (o.trans && t.trans) { P.main.forEach((x, i) => { if (i > 0) x.trans = { ...t.trans }; }); done.push('轉場'); }
  if (o.frame && t.ratio) { P.ratio = t.ratio; P.endFade = t.endFade || 0; applyRatio(); done.push('畫面比例'); }
  if (o.subs && t.subStyle) P.subStyle = JSON.parse(JSON.stringify(t.subStyle));
  // 5. 背景音樂
  if (o.music && t.music) {
    const got = await edgeFile(t, 'music');
    if (got) {
      const before = P.music.length; await addFiles([got[0]], got[1] ? [got[1]] : null);
      const m = P.music[P.music.length - 1];
      if (m && P.music.length > before) { total = layout(); Object.assign(m, { start: 0, dur: total, volume: t.music.volume, duck: t.music.duck, duckLevel: t.music.duckLevel, fadeIn: t.music.fadeIn, fadeOut: t.music.fadeOut }); done.push('背景音樂'); }
    }
  }
  commit(); changed(); autoZoom();
  // 6. 自動字幕（只做這次加進來的影片）
  let subsN = 0;
  if (o.subs && t.autoSubs) {
    const ids = [...new Set(P.main.filter(x => newIds.has(x.id) && x.type === 'clip').map(x => x.assetId))].filter(id => { const a = asset(id); return a && a.hasAudio; });
    if (ids.length && store.get('engine', 'local') === 'api' && !$('apiKey').value.trim()) toast('字幕：雲端辨識要先到「設定」填 API 金鑰，這次先跳過', 5000);
    else for (const id of ids) { const a = asset(id); if (!a.raw.done) { a.raw = a.raw || { segs: [], until: 0, done: false }; asrQueue.push(id); a._st = '排隊中…'; subsN++; } }
    if (subsN) { renderAssets(); runAsr(); done.push('字幕（產生中）'); }
  }
  await saveNow();
  toast('⚡ 完成：' + (done.length ? done.join('、') : '已加入影片') + (subsN ? '。字幕正在背景產生，可以先開始剪' : ''), 7000);
}

async function duplicateProject(id) {
  const data = id === P.id ? serialize() : await DB.get('proj:' + id); if (!data) return;
  data.id = uid(); data.name = (data.name || '專案') + '（複製）';
  await DB.put('proj:' + data.id, data);
  const list = (await DB.get('projList')) || [], src = list.find(x => x.id === id) || {};
  list.unshift({ ...src, id: data.id, name: data.name, updated: Date.now() }); await DB.put('projList', list);
  renderProjects(); toast('已複製');
}
async function deleteProject(id) {
  const list = (await DB.get('projList')) || [], e = list.find(x => x.id === id);
  if (!await ask('刪除專案「' + ((e && e.name) || '') + '」？\n時間軸、字幕都會刪掉，沒辦法復原。（原始影片檔不會被刪）', '刪除')) return;
  const data = id === P.id ? serialize() : await DB.get('proj:' + id);
  if (data) for (const a of data.assets || []) DB.del('h:' + a.id);
  await DB.del('proj:' + id); await DB.del('vers:' + id);
  const rest = list.filter(x => x.id !== id); await DB.put('projList', rest);
  if (id === P.id) {
    const carry = teardown();
    const next = rest[0] && await DB.get('proj:' + rest[0].id);
    await openProject(next || newProject(), carry); await saveNow();
  }
  renderProjects(); toast('已刪除');
}
async function exportProjectFile(id) {
  const cur = !id || id === P.id;
  if (cur) P.lastBackup = Date.now();
  const data = cur ? serialize() : await DB.get('proj:' + id); if (!data) return;
  if (!cur) { data.lastBackup = Date.now(); await DB.put('proj:' + id, data); }
  const blob = new Blob([JSON.stringify({ app: 'Q Cut', version: 1, exported: new Date().toISOString(), project: data })], { type: 'application/json' });
  const d = new Date(), p2 = n => String(n).padStart(2, '0');
  const ok = await download(safeName(data.name) + '_剪接進度_' + p2(d.getMonth() + 1) + p2(d.getDate()) + '-' + p2(d.getHours()) + p2(d.getMinutes()) + '.qcut', blob);
  if (ok) { toast('剪接進度檔已下載（不含影片，影片要另外帶）', 3500); if (cur) { scheduleSave(); renderInspector.force = true; renderInspector(); } }
  else if (cur) delete P.lastBackup;
  if (document.getElementById('projDlg').open) renderProjects();
  return ok;
}
async function importProjectFile(file) {
  let obj; try { obj = JSON.parse(await file.text()); } catch (e) { return toast('這不是 Q Cut 的剪接進度檔'); }
  const data = obj && (obj.app === 'Q Cut' || obj.app === '剪接高手') && obj.project;
  if (!data || !Array.isArray(data.main)) return toast('這不是 Q Cut 的剪接進度檔');
  return importData(data);
}
async function importData(data, extra) {
  delete data.packNames;
  const list = (await DB.get('projList')) || [];
  const loc = data.id && list.find(x => x.id === data.id);
  if (loc) {
    // 同一個專案：檔案比較新才問要不要取代，不然直接打開這台電腦上的
    const fileT = data.updated || 0, locT = loc.updated || 0;
    let useFile = false;
    if (fileT > locT + 60000) useFile = await ask('這台電腦上已經有「' + (loc.name || '') + '」（最後修改 ' + fmtWhen(locT) + '）。\n進度檔裡的版本比較新（' + fmtWhen(fileT) + '），要用進度檔取代嗎？\n（這台電腦上的會先存成一份舊版本）', '用進度檔的版本');
    if (!useFile) {
      if (loc.id !== P.id) await switchProject(loc.id); else $('projDlg').open && $('projDlg').close();
      if (extra) { for (const a of P.assets) { const c = extra.get(a.name + '|' + a.size); if (c && !files.has(a.id)) { files.set(a.id, c[0]); handles.set(a.id, c[1]); DB.put('h:' + a.id, c[1]); } } refreshRelink(); changed(); }
      return toast(fileT > locT + 60000 ? '已打開這台電腦上的版本' : '這台電腦上的版本是一樣或比較新的，已直接打開', 4000);
    }
    const old = loc.id === P.id ? serialize() : await DB.get('proj:' + loc.id);
    if (old) await saveVersion(old, '被進度檔取代前');
  } else if (!data.id) data.id = uid();
  await saveNow(); const carry = teardown();
  if (extra) for (const [k, v] of extra) carry.set(k, v);
  await openProject(data, carry); await saveNow();
  $('projDlg').close(); switchTab('media');
  toast(missingAssets().length ? '已讀入剪接進度。請在「素材」按「選擇影片檔」，重新選一次這些影片' : '已打開剪接進度' + (extra ? '，影片都接上了' : ''), 5000);
}
const fmtWhen = t => { const d = new Date(t), p = n => String(n).padStart(2, '0'); return d.getFullYear() + '/' + p(d.getMonth() + 1) + '/' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()); };
async function renderProjects() {
  const list = (await DB.get('projList')) || [], ul = $('pjList'); ul.textContent = '';
  for (const e of list) {
    const li = document.createElement('li'); li.className = 'pj' + (e.id === P.id ? ' cur' : '');
    li.innerHTML = `<div class="thumb" style="background-image:url('${e.poster || ''}')"></div>
      <div><div class="nm">${esc(e.name || '未命名專案')}${e.id === P.id ? '<span class="badge">目前</span>' : ''}</div>
      <div class="meta">${e.dur ? fmtDur(e.dur) + ' · ' : ''}${e.clips || 0} 段 · 最後修改 ${e.updated ? fmtWhen(e.updated) : ''}</div>
      <div class="meta">${e.backup ? '進度檔：' + fmtWhen(e.backup) + (e.updated - e.backup > 60000 ? '（之後又改過）' : '') : '還沒下載過進度檔'}</div></div>
      <div class="acts"><button class="btn sm primary" data-a="open">${e.id === P.id ? '繼續剪' : '開啟'}</button><button class="btn sm" data-a="dup">複製</button><button class="btn sm" data-a="exp">下載進度檔</button><button class="btn sm" data-a="ver">舊版本</button><button class="btn sm danger" data-a="del">刪除</button></div>`;
    li.querySelectorAll('button').forEach(b => b.onclick = () => ({ open: switchProject, dup: duplicateProject, exp: exportProjectFile, ver: openVersions, del: deleteProject })[b.dataset.a](e.id));
    ul.append(li);
  }
  if (!list.length) ul.innerHTML = '<li class="hint">還沒有專案</li>';
}
async function renderCloudBox() {
  const box = $('cloudBox');
  if (!Cloud.cloudAvailable()) {
    box.innerHTML = `<div class="head">${icon('cloud')}<b>Google 雲端硬碟</b></div><p class="hint">雲端同步要在正式網址（moloch7.github.io/video-editor）才能用，Claude 的預覽版連不到 Google。</p>`;
    return;
  }
  if (!Cloud.isOnline()) {
    box.innerHTML = `<div class="head">${icon('cloud')}<b>Google 雲端硬碟</b>${Cloud.wasConnected() ? `<span class="hint" style="margin:0">（${esc(Cloud.cloudEmail())}，需要重新連線）</span>` : ''}</div>
      <p class="hint">連線後，剪接進度會自動存到你自己的 Google 雲端硬碟「Q Cut 剪接進度」資料夾。換電腦時登入同一個 Google 帳號，就能直接打開繼續剪（影片檔還是要自己帶過去）。Q Cut 只看得到它自己建立的檔案。</p>
      <button class="btn primary" id="cloudConnect">${icon('cloud')}${Cloud.wasConnected() ? '重新連線' : '用 Google 帳號連線'}</button>`;
    box.querySelector('#cloudConnect').onclick = async () => { try { await Cloud.connect(true); toast('已連線 Google 雲端硬碟'); cloudState(); renderCloudBox(); syncCloud(); } catch (e) { toast(e.message, 4000); } };
    return;
  }
  box.innerHTML = `<div class="head">${icon('cloud')}<b>Google 雲端硬碟</b><span class="hint" style="margin:0">已連線 ${esc(Cloud.cloudEmail())}</span><span class="grow"></span><button class="btn sm ghost" id="cloudOut">中斷連線</button></div>
    <div class="row wrap" style="margin:6px 0 0"><label class="chk" style="margin:0"><input type="checkbox" id="cloudAutoChk" ${cloudAuto() ? 'checked' : ''}> 自動同步目前的專案</label><span class="grow"></span><button class="btn sm" id="cloudNow">${icon('upload')}立即存到雲端</button></div>
    ${cloudErr ? `<p class="hint" style="color:var(--warn,#e0884a);margin:6px 0 0">上次同步失敗：${esc(cloudErr)}</p>` : ''}
    <ul class="cloudlist" id="cloudList"><li class="hint">讀取雲端上的專案…</li></ul>`;
  box.querySelector('#cloudOut').onclick = () => { Cloud.disconnect(); cloudLast = 0; cloudState(); renderCloudBox(); toast('已中斷連線（雲端上的檔案還在）'); };
  box.querySelector('#cloudAutoChk').onchange = e => { store.set('cloudAuto', e.target.checked ? '1' : '0'); if (e.target.checked) syncCloud(); };
  box.querySelector('#cloudNow').onclick = async () => { await syncCloud(true); renderCloudBox(); };
  try {
    const list = await Cloud.listProjects(), local = (await DB.get('projList')) || [];
    const ul = box.querySelector('#cloudList'); if (!ul) return;
    if (!list.length) { ul.innerHTML = '<li class="hint" style="display:block">雲端上還沒有專案。打開任一個專案就會自動存上去。</li>'; return; }
    ul.innerHTML = '';
    for (const f of list) {
      const loc = local.find(x => x.id === f.pid), li = document.createElement('li');
      const note = !loc ? '這台電腦還沒有' : f.pid === P.id ? '目前開著的專案' : (loc.updated > f.modified + 60000 ? '這台電腦的版本比較新' : f.modified > loc.updated + 60000 ? '雲端的版本比較新' : '跟這台電腦一樣');
      li.innerHTML = `<div class="nm">${esc(f.name)}</div><div class="meta">雲端更新 ${fmtWhen(f.modified)} · ${note}</div>
        <div class="acts">${f.pid === P.id ? '' : `<button class="btn sm primary" data-a="open">開啟</button>`}<button class="btn sm ghost" data-a="del" title="移到雲端硬碟的垃圾桶" aria-label="刪除雲端上的「${esc(f.name)}」">${icon('trash')}</button></div>`;
      const op = li.querySelector('[data-a=open]');
      if (op) op.onclick = () => openCloudProject(f, loc);
      li.querySelector('[data-a=del]').onclick = async () => {
        if (!await ask('把雲端上的「' + f.name + '」移到 Google 雲端硬碟的垃圾桶？\n（這台電腦上的專案不受影響，30 天內可以從雲端硬碟垃圾桶救回來）', '移到垃圾桶')) return;
        try { await Cloud.trashProject(f.fileId); toast('已移到雲端硬碟垃圾桶'); renderCloudBox(); } catch (e) { toast(e.message, 4000); }
      };
      ul.append(li);
    }
  } catch (e) { const ul = box.querySelector('#cloudList'); if (ul) ul.innerHTML = `<li class="hint" style="display:block">${esc(e.message)}</li>`; }
}
async function openCloudProject(f, loc) {
  if (loc && loc.updated > f.modified + 60000 && !await ask('這台電腦上的「' + loc.name + '」比雲端的版本新。\n確定要用雲端的版本取代這台電腦上的？', '用雲端版本')) return;
  try {
    toast('從雲端讀取中…');
    const obj = await Cloud.downloadProject(f.fileId), data = obj && obj.project;
    if (!data || !Array.isArray(data.main)) return toast('雲端上的檔案讀不出來');
    if (loc) { const old = loc.id === P.id ? serialize() : await DB.get('proj:' + loc.id); if (old) await saveVersion(old, '被雲端版本取代前'); }
    await saveNow(); await flushCloud(); const carry = teardown(); await openProject(data, carry); cloudDirty = false; await saveNow();
    $('projDlg').close(); switchTab('media');
    toast(missingAssets().length ? '已打開雲端的專案。請在「素材」按「選擇影片檔」，重新選一次這些影片' : '已打開雲端的專案', 5000);
  } catch (e) { toast(e.message, 4000); }
}
async function openProjects() { if (playing) pause(); await saveNow(); await renderProjects(); $('projDlg').showModal(); renderCloudBox(); }
menu('projBtn', 'projMenu');
$('pmAll').onclick = openProjects;
$('pmNew').onclick = createProject;
$('pmOpen').onclick = () => $('pjFile').click();
$('pmPack').onclick = () => { if (!canPack()) return toast('讀入打包資料夾要用電腦版的 Chrome 或 Edge', 4000); $('pjPackOpen').click(); };
$('pmVer').onclick = () => openVersions();
$('emptyOpen').onclick = $('emptyOpen2').onclick = () => $('pjFile').click();
$('pjNew').onclick = createProject;
$('pjImport').onclick = () => $('pjFile').click();
// 安裝成 App 後，在電腦裡雙擊 .qcut 檔就會從這裡打開
const isQcut = f => /\.qcut(\.json)?$/i.test(f.name);
if ('launchQueue' in window) window.launchQueue.setConsumer(async p => {
  if (!p.files || !p.files.length) return;
  try { const f = await p.files[0].getFile(); if (isQcut(f)) { await ready; importProjectFile(f); } } catch (e) { toast('打不開這個檔案：' + (e.message || e)); }
});
$('pjFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) importProjectFile(f); };

/* =========================================================
   舊版本（每 10 分鐘自動留一份，只存在這台電腦）
   ========================================================= */
const VER_KEEP = 30, VER_GAP = 10 * 60 * 1000;
const verLast = new Map();
const verSig = d => { const j = JSON.stringify(d, (k, v) => k === 'updated' || k === 'lastBackup' || k === 'raw' || k === 'poster' ? undefined : v); let h = 5381; for (let i = 0; i < j.length; i++) h = (h * 33 + j.charCodeAt(i)) | 0; return h + ':' + j.length; };
const verDur = d => (d.main || []).reduce((t, it) => t + (it.type === 'clip' ? (it.out - it.in) / (it.speed || 1) : it.dur || 0), 0);
async function saveVersion(data, why) {
  if (!data || !data.id || !(data.main || []).length) return;
  const k = 'vers:' + data.id, list = (await DB.get(k)) || [], sig = verSig(data);
  if (list[0] && list[0].sig === sig) return;
  const copy = JSON.parse(JSON.stringify(data, (kk, v) => kk === 'raw' ? undefined : v));
  list.unshift({ t: Date.now(), why: why || '', sig, dur: verDur(data), clips: data.main.length, data: copy });
  if (list.length > VER_KEEP) list.length = VER_KEEP;
  await DB.put(k, list); verLast.set(data.id, Date.now());
}
async function autoVersion(data) {
  try {
    if (!verLast.has(data.id)) { const l = (await DB.get('vers:' + data.id)) || []; verLast.set(data.id, l[0] ? l[0].t : 0); }
    if (Date.now() - verLast.get(data.id) >= VER_GAP) await saveVersion(data, '自動');
  } catch (e) { console.warn(e); }
}
async function openVersions(id) {
  id = id || P.id;
  if (id === P.id) await saveNow();
  const list = (await DB.get('vers:' + id)) || [];
  const pl = (await DB.get('projList')) || [], e = pl.find(x => x.id === id) || {};
  $('verTitle').textContent = '舊版本：' + (e.name || P.name || '未命名專案');
  const ul = $('verList'); ul.textContent = '';
  if (!list.length) ul.innerHTML = '<li class="hint" style="display:block">還沒有舊版本。剪接 10 分鐘後就會自動留第一份。</li>';
  list.forEach((v, i) => {
    const li = document.createElement('li');
    li.innerHTML = `<div class="nm">${fmtWhen(v.t)}${v.why && v.why !== '自動' ? ` <span class="badge">${esc(v.why)}</span>` : ''}</div><div class="meta">${fmtDur(v.dur || 0)} · ${v.clips || 0} 段</div>
      <div class="acts"><button class="btn sm primary" data-a="back">還原</button><button class="btn sm" data-a="copy">另存新專案</button></div>`;
    li.querySelector('[data-a=back]').onclick = () => restoreVersion(id, list[i]);
    li.querySelector('[data-a=copy]').onclick = () => versionAsNew(list[i]);
    ul.append(li);
  });
  if (!$('verDlg').open) $('verDlg').showModal();
}
async function restoreVersion(id, v) {
  if (!await ask('把專案還原成 ' + fmtWhen(v.t) + ' 的樣子？\n現在的樣子會先存成一份舊版本，之後還可以換回來。', '還原')) return;
  const cur = id === P.id ? serialize() : await DB.get('proj:' + id);
  if (cur) await saveVersion(cur, '還原前');
  const data = JSON.parse(JSON.stringify(v.data)); data.id = id;
  if (cur && cur.name) data.name = cur.name; // 專案名稱跟著現在的，不要被舊版本改回去
  if (cur) for (const a of data.assets || []) { const o = (cur.assets || []).find(x => x.id === a.id); if (o && o.raw) a.raw = o.raw; }
  $('verDlg').close();
  if (id === P.id) { await flushCloud(); const carry = teardown(); await openProject(data, carry); await saveNow(); }
  else { await DB.put('proj:' + id, data); await switchProject(id); }
  $('projDlg').open && $('projDlg').close();
  toast('已還原成 ' + fmtWhen(v.t) + ' 的版本');
}
async function versionAsNew(v) {
  const data = JSON.parse(JSON.stringify(v.data)); data.id = uid();
  data.name = (data.name || '專案') + '（' + fmtWhen(v.t).slice(5) + ' 版）';
  $('verDlg').close(); await importData(data);
}
$('verBtn').onclick = () => openVersions();
$('verClose').onclick = () => $('verDlg').close();

/* =========================================================
   匯出給其他剪接軟體（XML）
   ========================================================= */
let nleTarget = 'fcp7';
const packNameMap = () => { const used = new Set(), m = new Map(); for (const a of P.assets) { let n = a.name, i = 2; while (used.has(n.toLowerCase())) { const dot = a.name.lastIndexOf('.'); n = dot > 0 ? a.name.slice(0, dot) + '_' + i + a.name.slice(dot) : a.name + '_' + i; i++; } used.add(n.toLowerCase()); m.set(a.id, n); } return m; };
function nleTimeline(names) {
  layout();
  return NLE.flatten(P, { itemDur, sp, transOf: itemTrans, markers: tlMarkers(), fileName: a => (names && names.get(a.id)) || a.name });
}
function nleFiles(T, which) {
  const [W, H] = dims(), nm = P.name || '未命名專案', base = safeName(nm), out = [];
  if (which.includes('fcp7')) out.push([base + '_Premiere-DaVinci.xml', NLE.toFCP7(nm, W, H, T)]);
  if (which.includes('fcpx')) out.push([base + '_FinalCut.fcpxml', NLE.toFCPXML(nm, W, H, T)]);
  return out;
}
function openNle() {
  if (!P.main.length) return toast('時間軸上還沒有東西');
  const T = nleTimeline(), lines = NLE.reportLines(T.rep);
  $('nleReport').innerHTML = `<div class="head"><b>會帶過去</b></div><p class="hint" style="margin:2px 0 8px">片段順序和剪接點、音量、背景音樂、轉場（變成交叉溶接）、標記和章節</p>` +
    (lines.length ? `<div class="head"><b>帶不過去／要注意</b></div><ul class="hint steps" style="margin:2px 0 0">${lines.map(l => '<li>' + esc(l) + '</li>').join('')}</ul>` : '');
  $('nleSrt').closest('label').hidden = !tlSubs().length;
  $('nleDlg').showModal();
}
$('nleTarget').onclick = e => { const b = e.target.closest('.chip'); if (!b) return; nleTarget = b.dataset.k; $('nleTarget').querySelectorAll('.chip').forEach(c => c.setAttribute('aria-pressed', c === b)); };
$('nleBtn').onclick = openNle;
$('nleClose').onclick = () => $('nleDlg').close();
$('nleGo').onclick = async () => {
  const T = nleTimeline();
  for (const [n, txt] of nleFiles(T, [nleTarget])) if (!await download(n, new Blob([txt], { type: 'application/xml' }))) return;
  if ($('nleSrt').checked && tlSubs().length) await download(safeName(P.name) + '.srt', new Blob([srtText()], { type: 'text/plain;charset=utf-8' }));
  $('nleDlg').close(); toast('已下載。在那個軟體用「匯入」打開，再把影片指到原本的資料夾', 4500);
};

/* =========================================================
   打包專案（含影片）／打開打包資料夾
   ========================================================= */
const canPack = () => typeof window.showDirectoryPicker === 'function';
let packBusy = false, packAbort = false;
function openPack() {
  if (!canPack()) return toast('打包要用電腦版的 Chrome 或 Edge（手機和 Safari 不支援選資料夾）', 4500);
  if (!P.assets.length) return toast('這個專案還沒有素材');
  const miss = missingAssets(), size = P.assets.filter(a => files.has(a.id)).reduce((t, a) => t + (a.size || 0), 0);
  $('packInfo').innerHTML = `會複製 ${P.assets.length - miss.length} 個檔案，共約 <b>${fmtSize(size)}</b>，請確認存放的位置（例如隨身碟）空間夠。` + (miss.length ? `<br><b>注意：</b>有 ${miss.length} 個素材還沒連結（${esc(miss.map(a => a.name).slice(0, 3).join('、'))}${miss.length > 3 ? '…' : ''}），不會被複製進去。可以先到「素材」重新選檔再打包。` : '');
  $('packProg').hidden = true; $('packState').textContent = ''; $('packGo').disabled = false; $('packClose').textContent = '取消';
  $('packDlg').showModal();
}
async function writeText(dir, name, text) { const h = await dir.getFileHandle(name, { create: true }); const w = await h.createWritable(); await w.write(new Blob([text])); await w.close(); }
async function doPack() {
  let root; try { root = await window.showDirectoryPicker({ id: 'qcut-pack', mode: 'readwrite' }); } catch (e) { return; }
  packBusy = true; packAbort = false; $('packGo').disabled = true; $('packClose').textContent = '停止';
  const base = safeName(P.name || '未命名專案');
  try {
    let folderName = base + '_Q Cut打包', n = 2;
    while (true) { try { await root.getDirectoryHandle(folderName); folderName = base + '_Q Cut打包_' + n++; } catch (e) { break; } }
    const dir = await root.getDirectoryHandle(folderName, { create: true }), media = await dir.getDirectoryHandle('素材', { create: true });
    const names = packNameMap(), todo = P.assets.filter(a => files.has(a.id));
    const totalB = todo.reduce((t, a) => t + (files.get(a.id).size || 0), 0) || 1; let done = 0;
    $('packProg').hidden = false;
    for (const a of todo) {
      if (packAbort) throw new Error('已停止');
      const f = files.get(a.id); $('packState').textContent = '複製中：' + names.get(a.id);
      const h = await media.getFileHandle(names.get(a.id), { create: true }), w = await h.createWritable();
      const rd = f.stream().getReader();
      try {
        while (true) { const { value, done: end } = await rd.read(); if (end) break; if (packAbort) { await w.abort(); throw new Error('已停止'); } await w.write(value); done += value.byteLength; $('packBar').style.width = (done / totalB * 100).toFixed(1) + '%'; }
        await w.close();
      } catch (e) { try { await w.abort(); } catch (e2) {} throw e; }
    }
    $('packState').textContent = '寫入剪接進度和 XML…';
    const data = serialize(); data.packNames = Object.fromEntries(names);
    await writeText(dir, base + '.qcut', JSON.stringify({ app: 'Q Cut', version: 1, exported: new Date().toISOString(), packed: true, project: data }));
    if (P.main.length) for (const [fn, txt] of nleFiles(nleTimeline(names), ['fcp7', 'fcpx'])) await writeText(dir, fn, txt);
    if (tlSubs().length) await writeText(dir, base + '.srt', srtText());
    await writeText(dir, '說明.txt', [
      '這是 Q Cut 打包的專案「' + (P.name || '') + '」，' + fmtWhen(Date.now()) + ' 打包。', '',
      '用 Q Cut 接著剪：打開 https://moloch7.github.io/video-editor/ →「我的專案」→「打開打包資料夾」→ 選這個資料夾。影片會自動接上。', '',
      '用其他剪接軟體：',
      '・Premiere Pro：檔案 → 匯入 → 選 _Premiere-DaVinci.xml',
      '・DaVinci Resolve：檔案 → 匯入 → 時間軸 → 選 _Premiere-DaVinci.xml',
      '・Final Cut Pro：檔案 → 匯入 → XML → 選 _FinalCut.fcpxml',
      '軟體問影片在哪時，指到這裡的「素材」資料夾。字幕請另外匯入 .srt。', '',
      '調色、文字頁、疊字、Logo 是 Q Cut 自己的效果，其他軟體不會出現。'].join('\r\n'));
    P.lastBackup = Date.now(); scheduleSave();
    $('packBar').style.width = '100%'; $('packState').textContent = '完成！資料夾名稱：' + folderName;
    $('packClose').textContent = '關閉'; toast('打包完成：' + folderName, 4000);
  } catch (e) {
    $('packState').textContent = (e.message === '已停止' ? '已停止，資料夾裡的檔案可能不完整，可以刪掉重來' : '打包失敗：' + (e.message || e)); $('packGo').disabled = false; $('packClose').textContent = '關閉';
  } finally { packBusy = false; }
}
$('packBtn').onclick = openPack;
$('packGo').onclick = doPack;
$('packClose').onclick = () => { if (packBusy) { packAbort = true; return; } $('packDlg').close(); };
$('pjPackOpen').hidden = !canPack();
$('pjPackOpen').onclick = async () => {
  let dir; try { dir = await window.showDirectoryPicker({ id: 'qcut-pack', mode: 'read' }); } catch (e) { return; }
  try {
    let jf = null; for await (const [n, h] of dir.entries()) if (h.kind === 'file' && /\.qcut(\.json)?$/i.test(n)) { jf = h; break; }
    if (!jf) return toast('這個資料夾裡找不到剪接進度檔（.qcut），請選 Q Cut 打包出來的那個資料夾', 4500);
    const obj = JSON.parse(await (await jf.getFile()).text()), data = obj && (obj.app === 'Q Cut' || obj.app === '剪接高手') && obj.project;
    if (!data || !Array.isArray(data.main)) return toast('這不是 Q Cut 的剪接進度檔');
    let media = null; try { media = await dir.getDirectoryHandle('素材'); } catch (e) {}
    const extra = new Map(), pn = data.packNames || {};
    if (media) for (const a of data.assets || []) {
      try { const h = await media.getFileHandle(pn[a.id] || a.name); const f = await h.getFile(); if (f.size === a.size) extra.set(a.name + '|' + a.size, [f, h]); } catch (e) {}
    }
    await importData(data, extra.size ? extra : null);
  } catch (e) { toast('讀不出來：' + (e.message || e), 4500); }
};

$('pjClose').onclick = () => $('projDlg').close();

/* =========================================================
   開始：載入上次的專案
   ========================================================= */
window.addEventListener('beforeunload', e => { if (asrRunning || exCtrl) { e.preventDefault(); e.returnValue = ''; } });
document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });
let readyRes; const ready = new Promise(r => readyRes = r);
(async () => {
  const cid = await DB.get('currentProj');
  let data = cid ? await DB.get('proj:' + cid) : null;
  if (!data) { const legacy = await DB.get('project'); if (legacy && legacy.v === 1) { data = legacy; data.id = data.id || uid(); } }
  if (!data) { const list = (await DB.get('projList')) || []; if (list[0]) data = await DB.get('proj:' + list[0].id); }
  px = zoomToPx(500); $('zoom').value = 500;
  await loadCustomFonts();
  await openProject(data || newProject(), null);
  if (data) { await saveNow(); DB.del('project'); $('saveState').textContent = '已載入上次的專案'; }
  readyRes();
})();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
