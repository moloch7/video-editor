// 匯出給其他剪接軟體的時間軸檔
// FCP7 XML（Premiere Pro、DaVinci Resolve 都能匯入）、FCPXML（Final Cut Pro）
// 只帶得過去「剪接」：片段順序、入出點、音量、背景音樂、轉場、標記。
// 調色、字卡、疊字、Logo 等效果是 Q Cut 自己畫的，其他軟體讀不懂，會在報告裡列出來。

const X = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const FPS = 30;
const fr = s => Math.round(s * FPS);
const db = v => v <= 0.0001 ? -96 : 20 * Math.log10(v);

// 把 Q Cut 專案攤平成一般時間軸：V1 影片、A1 片段聲音、A2 背景音樂
export function flatten(P, { itemDur, sp, transOf, markers, fileName }) {
  const rep = { title: 0, speed: 0, color: 0, overlays: (P.overlays || []).length, logo: !!P.logo, subs: 0 };
  const asset = id => P.assets.find(a => a.id === id);
  const v = [], a = [], m = [], tr = [];
  let t = 0;
  P.main.forEach((it, i) => {
    const d = itemDur(it), s = t; t += d;
    const tx = transOf(i); if (tx && i > 0) tr.push({ at: s, d: tx.d, type: tx.type });
    if (it.type === 'title') { rep.title++; m.push({ t: s, name: '文字頁：' + String(it.text || '').split('\n')[0] }); return; }
    const as = asset(it.assetId); if (!as) return;
    if (it.color && Object.keys(it.color).some(k => it.color[k])) rep.color++;
    if (it.type === 'image') { v.push({ kind: 'still', as, file: fileName(as), start: s, dur: d }); return; }
    if (sp(it) !== 1) rep.speed++;
    if (as.hasVideo !== false) v.push({ kind: 'clip', as, file: fileName(as), start: s, dur: d, in: it.in, out: it.out, speed: sp(it) });
    if (as.hasAudio !== false && !it.muted) a.push({ as, file: fileName(as), start: s, dur: d, in: it.in, out: it.out, speed: sp(it), vol: it.volume ?? 1 });
  });
  const music = [];
  for (const mu of P.music || []) {
    const as = asset(mu.assetId); if (!as) continue;
    const len = Math.max(0.05, (mu.out ?? as.duration) - (mu.in || 0));
    let at = mu.start, left = mu.dur;
    while (left > 0.02) { const d = Math.min(len, left); music.push({ as, file: fileName(as), start: at, dur: d, in: mu.in || 0, out: (mu.in || 0) + d, speed: 1, vol: mu.volume ?? 0.5 }); at += d; left -= d; }
  }
  for (const mk of markers) m.push({ t: mk.t, name: mk.name });
  for (const as of P.assets) if (as.subs && as.subs.length) rep.subs += as.subs.length;
  return { total: t, v, a, music, markers: m.sort((x, y) => x.t - y.t), trans: tr, rep };
}

function fileXml(f, seen) {
  if (seen.has(f.as.id)) return `<file id="file-${seen.get(f.as.id)}"/>`;
  const n = seen.size + 1; seen.set(f.as.id, n);
  const still = !f.as.duration || f.kind === 'still';
  const dur = still ? fr(3600) : fr(f.as.duration);
  return `<file id="file-${n}"><name>${X(f.file)}</name><pathurl>file://localhost/${encodeURI(f.file)}</pathurl>
<rate><timebase>${FPS}</timebase><ntsc>FALSE</ntsc></rate><duration>${dur}</duration>
<media>${f.as.hasVideo !== false || still ? `<video><samplecharacteristics><width>${f.as.width || 1920}</width><height>${f.as.height || 1080}</height></samplecharacteristics></video>` : ''}${f.as.hasAudio && !still ? '<audio><samplecharacteristics><depth>16</depth><samplerate>48000</samplerate></samplecharacteristics><channelcount>2</channelcount></audio>' : ''}</media></file>`;
}

// FCP7 XML（xmeml v5）
export function toFCP7(name, W, H, T) {
  const seen = new Map(); let id = 0;
  const rate = `<rate><timebase>${FPS}</timebase><ntsc>FALSE</ntsc></rate>`;
  const speedFx = s => s === 1 ? '' : `<filter><effect><name>Time Remap</name><effectid>timeremap</effectid><effectcategory>motion</effectcategory><effecttype>motion</effecttype><mediatype>video</mediatype>
<parameter><parameterid>speed</parameterid><name>speed</name><value>${Math.round(s * 100)}</value></parameter><parameter><parameterid>reverse</parameterid><name>reverse</name><value>FALSE</value></parameter></effect></filter>`;
  const volFx = v => v === 1 ? '' : `<filter><effect><name>Audio Levels</name><effectid>audiolevels</effectid><effectcategory>audiolevels</effectcategory><effecttype>audiolevels</effecttype><mediatype>audio</mediatype>
<parameter><parameterid>level</parameterid><name>Level</name><valuemin>0</valuemin><valuemax>3.98109</valuemax><value>${Math.min(3.98, v).toFixed(4)}</value></parameter></effect></filter>`;
  const clip = (c, audio) => {
    const st = fr(c.start), en = fr(c.start + c.dur);
    const isStill = c.kind === 'still';
    const inn = isStill ? 0 : fr(c.in), out = isStill ? en - st : fr(c.out);
    return `<clipitem id="clipitem-${++id}"><name>${X(c.file)}</name><enabled>TRUE</enabled><duration>${isStill ? fr(3600) : fr(c.as.duration)}</duration>${rate}
<start>${st}</start><end>${en}</end><in>${inn}</in><out>${out}</out>${fileXml(c, seen)}${audio ? '<sourcetrack><mediatype>audio</mediatype><trackindex>1</trackindex></sourcetrack>' + volFx(c.vol) : speedFx(c.speed || 1)}${audio && c.speed !== 1 ? speedFx(c.speed) : ''}</clipitem>`;
  };
  const transXml = T.trans.map(x => {
    const half = Math.max(1, Math.round(fr(x.d) / 2));
    const nm = x.type === 'black' ? ['Dip to Color Dissolve', 'dipcolor'] : ['Cross Dissolve', 'Cross Dissolve'];
    return `<transitionitem><start>${fr(x.at) - half}</start><end>${fr(x.at) + half}</end><alignment>center</alignment>${rate}
<effect><name>${nm[0]}</name><effectid>${nm[1]}</effectid><effectcategory>Dissolve</effectcategory><effecttype>transition</effecttype><mediatype>video</mediatype></effect></transitionitem>`;
  }).join('\n');
  const vTrack = T.v.map(c => clip(c, false)).join('\n');
  const aTrack = T.a.map(c => clip(c, true)).join('\n');
  const mTrack = T.music.map(c => clip(c, true)).join('\n');
  const markers = T.markers.map(mk => `<marker><name>${X(mk.name)}</name><comment></comment><in>${fr(mk.t)}</in><out>-1</out></marker>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xmeml>
<xmeml version="5">
<sequence id="sequence-1"><name>${X(name)}</name><duration>${fr(T.total)}</duration>${rate}
<timecode>${rate}<string>00:00:00:00</string><frame>0</frame><displayformat>NDF</displayformat></timecode>
<media>
<video><format><samplecharacteristics>${rate}<width>${W}</width><height>${H}</height><pixelaspectratio>square</pixelaspectratio><anamorphic>FALSE</anamorphic></samplecharacteristics></format>
<track>
${vTrack}
${transXml}
</track>
</video>
<audio><numOutputChannels>2</numOutputChannels>
<track>
${aTrack}
</track>
<track>
${mTrack}
</track>
</audio>
</media>
${markers}
</sequence>
</xmeml>
`;
}

// FCPXML 1.10（Final Cut Pro）
export function toFCPXML(name, W, H, T) {
  const tm = s => fr(s) + '/' + FPS + 's';
  const res = [`<format id="r1" name="FFVideoFormat${H}p${FPS}" frameDuration="1/${FPS}s" width="${W}" height="${H}"/>`];
  const ids = new Map();
  const ref = c => {
    if (ids.has(c.as.id)) return ids.get(c.as.id);
    const r = 'r' + (ids.size + 2); ids.set(c.as.id, r);
    const still = c.kind === 'still' || !c.as.duration;
    let fmt = '';
    if (c.as.hasVideo !== false || still) { const fid = r + 'f'; res.push(still ? `<format id="${fid}" name="FFVideoFormatRateUndefined" width="${c.as.width || W}" height="${c.as.height || H}"/>` : `<format id="${fid}" frameDuration="1/${FPS}s" width="${c.as.width || W}" height="${c.as.height || H}"/>`); fmt = ` format="${fid}"`; }
    res.push(`<asset id="${r}" name="${X(c.file)}" start="0s" duration="${still ? '0s' : tm(c.as.duration)}" hasVideo="${c.as.hasVideo !== false || still ? 1 : 0}" hasAudio="${c.as.hasAudio && !still ? 1 : 0}"${fmt}${still ? '' : ' audioSources="1" audioChannels="2" audioRate="48000"'}><media-rep kind="original-media" src="file:///${encodeURI(c.file)}"/></asset>`);
    return r;
  };
  // 主線（spine）：影片段、照片、文字頁變成空白（gap）
  const spine = [];
  const vmap = T.v.slice().sort((a, b) => a.start - b.start);
  let t = 0;
  const aOf = c => T.a.find(x => Math.abs(x.start - c.start) < 1e-3);
  for (const c of vmap) {
    if (c.start - t > 1 / FPS / 2) spine.push({ gap: true, start: t, dur: c.start - t });
    spine.push(c); t = c.start + c.dur;
  }
  if (T.total - t > 1 / FPS / 2) spine.push({ gap: true, start: t, dur: T.total - t });
  const conn = [];
  // 聲音只有在片段沒有畫面時（例如純聲音檔）才另外接上
  for (const c of T.a) if (!vmap.some(v => Math.abs(v.start - c.start) < 1e-3 && v.as.id === c.as.id)) conn.push({ ...c, lane: -1 });
  for (const c of T.music) conn.push({ ...c, lane: -2 });
  const parentOf = time => spine.find(s => time >= s.start - 1e-6 && time < s.start + s.dur - 1e-6) || spine[spine.length - 1];
  const kids = new Map();
  for (const c of conn) { const p = parentOf(c.start); if (!p) continue; if (!kids.has(p)) kids.set(p, []); kids.get(p).push(c); }
  for (const mk of T.markers) { const p = parentOf(mk.t); if (!p) continue; if (!kids.has(p)) kids.set(p, []); kids.get(p).push({ marker: true, ...mk }); }
  const localStart = s => s.gap || s.kind === 'still' ? 0 : s.in;
  const inner = s => (kids.get(s) || []).map(k => {
    const off = tm(localStart(s) + (k.marker ? k.t : k.start) - s.start);
    if (k.marker) return `<marker start="${off}" duration="1/${FPS}s" value="${X(k.name)}"/>`;
    const vol = Math.abs(db(k.vol)) > 0.05 ? `<adjust-volume amount="${db(k.vol).toFixed(1)}dB"/>` : '';
    return `<asset-clip ref="${ref(k)}" lane="${k.lane}" offset="${off}" name="${X(k.file)}" start="${tm(k.in)}" duration="${tm(k.dur)}" audioRole="${k.lane === -2 ? 'music' : 'dialogue'}">${vol}</asset-clip>`;
  }).join('');
  const body = spine.map(s => {
    if (s.gap) return `<gap name="空白" offset="${tm(s.start)}" start="0s" duration="${tm(s.dur)}">${inner(s)}</gap>`;
    if (s.kind === 'still') return `<video ref="${ref(s)}" offset="${tm(s.start)}" name="${X(s.file)}" start="0s" duration="${tm(s.dur)}">${inner(s)}</video>`;
    const a = aOf(s), vol = a && Math.abs(db(a.vol)) > 0.05 ? `<adjust-volume amount="${db(a.vol).toFixed(1)}dB"/>` : '';
    const mute = !a && s.as.hasAudio ? ' audioRole="dialogue" srcEnable="video"' : '';
    return `<asset-clip ref="${ref(s)}" offset="${tm(s.start)}" name="${X(s.file)}" start="${tm(s.in)}" duration="${tm(s.dur)}"${mute}>${vol}${inner(s)}</asset-clip>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.10">
<resources>
${res.join('\n')}
</resources>
<library><event name="Q Cut"><project name="${X(name)}">
<sequence format="r1" duration="${tm(T.total)}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">
<spine>
${body}
</spine>
</sequence>
</project></event></library>
</fcpxml>
`;
}

// 給使用者看的：哪些東西帶不過去
export function reportLines(rep) {
  const out = [];
  if (rep.title) out.push(`文字頁 ${rep.title} 張：會變成空白，並在那裡放一個標記`);
  if (rep.color) out.push(`調色 ${rep.color} 段：不會帶過去`);
  if (rep.speed) out.push(`變速 ${rep.speed} 段：Premiere／DaVinci 大多能帶過去，Final Cut 會變回正常速度，要再調一下`);
  if (rep.overlays) out.push(`疊字 ${rep.overlays} 個：不會帶過去`);
  if (rep.logo) out.push('Logo：不會帶過去');
  if (rep.subs) out.push('字幕：另外附一個 SRT 檔，在那邊匯入就好');
  return out;
}
