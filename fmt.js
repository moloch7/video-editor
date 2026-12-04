(function (root) {
  const CJK = '\\u3400-\\u9fff\\uf900-\\ufaff';
  const FW = '\\u3000-\\u303f\\uff00-\\uffef';
  const HALL = [/字幕(由|提供|製作|志願者)/, /amara/i, /請不吝.{0,2}(點贊|點讚)/, /(訂閱|點讚|按讚).{0,8}(轉發|打賞|分享|小鈴鐺)/, /明鏡.{0,3}點點/, /優優獨播/, /中文字幕/];
  const NA_KEEP = '個些裡里邊麼樣種時位次天年張條塊件份隻片根段本篇家兒一';
  const reNa = new RegExp('^那(?![' + NA_KEEP + '])[，、]?');
  let cc = null;
  function conv(s) {
    if (!cc) { try { cc = root.OpenCC ? root.OpenCC.Converter({ from: 'cn', to: 'tw' }) : (x => x); } catch (e) { cc = x => x; } }
    return cc(s);
  }
  const len = s => [...s].length;
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function parseRules(text) {
    const ops = [], head = [], errors = [];
    String(text || '').split(/\n/).forEach((raw, n) => {
      const l = raw.trim(); if (!l || l[0] === '#') return;
      let m;
      if ((m = l.match(/^\/(.+)\/([gimsuy]*)\s*(?:=>|=|＝)(.*)$/))) {
        try { ops.push({ re: new RegExp(m[1], m[2].includes('g') ? m[2] : m[2] + 'g'), to: m[3].trim() }); }
        catch (e) { errors.push('第 ' + (n + 1) + ' 行的正規表示式有誤'); }
      } else if ((m = l.match(/^句首刪除[:：](.+)$/))) head.push(m[1].trim().replace(/[，,]$/, ''));
      else if ((m = l.match(/^刪除[:：](.+)$/))) ops.push({ from: m[1].trim(), to: '' });
      else if ((m = l.match(/^([^=＝]+)[=＝](.*)$/))) ops.push({ from: m[1].trim(), to: m[2].trim() });
      else errors.push('第 ' + (n + 1) + ' 行看不懂：' + l);
    });
    return { ops, head, errors };
  }
  function normalize(text, rules) {
    let t = conv(String(text || ''));
    t = t.replace(/(\d)([.,:])(?=\d)/g, (m, a, p) => a + ({ '.': '\u0001', ',': '\u0002', ':': '\u0003' })[p]);
    t = t.replace(/\.{2,}|…+|⋯+/g, '，').replace(/,/g, '，').replace(/;/g, '；').replace(/:/g, '：')
      .replace(/\?/g, '？').replace(/!/g, '！').replace(/\(/g, '（').replace(/\)/g, '）').replace(/[.｡]/g, '。');
    t = t.replace(/\u0001/g, '.').replace(/\u0002/g, ',').replace(/\u0003/g, ':');
    t = t.replace(/[\s　]+/g, ' ').trim();
    t = t.replace(new RegExp('\\s*([' + FW + '])\\s*', 'g'), '$1');
    t = t.replace(new RegExp('([' + CJK + '])\\s+(?=[' + CJK + '])', 'g'), '$1，');
    for (const r of rules.ops) t = r.re ? t.replace(r.re, r.to) : t.split(r.from).join(r.to);
    t = t.replace(/[，、；：]*([。！？])[，、；：。！？]*/g, '$1').replace(/([，、；：])[，、；：]+/g, '$1');
    return t;
  }
  function clean(s, fillers, head) {
    let prev;
    s = s.replace(/^[，、；：\s]+/, '');
    do {
      prev = s;
      for (const f of fillers) s = s.replace(new RegExp('(^|[，、；：])' + esc(f) + '[，、]', 'g'), '$1');
      s = s.replace(reNa, '');
      for (const w of head || []) if (s.startsWith(w)) s = s.slice(w.length);
      for (const w of head || []) s = s.split(/(?<=[，、；：])/).map(c => c.startsWith(w) ? c.slice(w.length).replace(/^[，、]/, '') : c).join('');
      s = s.replace(/^[，、；：\s]+/, '');
    } while (s !== prev);
    s = s.replace(/[，、；：\s]+$/, '');
    if (fillers.includes(s)) s = '';
    return s;
  }
  const stripEnd = s => s.replace(/[，、；：\s]+$/, '').replace(/^[，、；：\s]+/, '');
  function hardSplit(s, max) {
    const cs = [...s], n = cs.length, parts = Math.ceil(n / max), size = Math.ceil(n / parts), out = [];
    let i = 0;
    while (i < n) {
      let j = Math.min(n, i + size);
      if (j < n) {
        let k = j;
        while (k > i + 1 && /[A-Za-z0-9]/.test(cs[k - 1]) && /[A-Za-z0-9]/.test(cs[k])) k--;
        if (k > i + 1 && j - k < 8) j = k;
      }
      out.push(cs.slice(i, j).join('').trim()); i = j;
    }
    return out.filter(Boolean);
  }
  function wrap(s, max) {
    if (len(s) <= max) return [s];
    const clauses = s.match(/[^，、；：]+[，、；：]*/g) || [s];
    const lines = []; let cur = '';
    for (const c of clauses) {
      if (len(stripEnd(cur + c)) <= max) { cur += c; continue; }
      if (stripEnd(cur)) lines.push(stripEnd(cur));
      cur = '';
      const body = stripEnd(c);
      if (len(body) > max) { const hs = hardSplit(body, max); lines.push(...hs.slice(0, -1)); cur = hs[hs.length - 1] + c.slice(c.indexOf(body) + body.length); }
      else cur = c;
    }
    if (stripEnd(cur)) lines.push(stripEnd(cur));
    return lines.filter(Boolean);
  }
  function build(segments, opt) {
    const out = []; let lastText = '', rep = 0;
    for (let k = 0; k < segments.length; k++) {
      const g = segments[k];
      const st = +g.start || 0;
      let en = g.end == null ? NaN : +g.end;
      if (!(en > st)) en = segments[k + 1] ? Math.max(st + 0.5, +segments[k + 1].start || 0) : st + 3;
      const t = normalize(g.text, opt.rules);
      if (!t || HALL.some(r => r.test(t))) continue;
      if (t === lastText) { if (++rep >= 2) continue; } else { lastText = t; rep = 0; }
      const cps = [...t], L = cps.length, T = i => st + (en - st) * (i / L);
      let i = 0;
      while (i < L) {
        let j = i;
        while (j < L && !'。！？'.includes(cps[j])) j++;
        const s = clean(cps.slice(i, j).join(''), opt.fillers, opt.rules.head);
        if (s) {
          const lines = wrap(s, opt.max), tot = lines.reduce((a, b) => a + len(b), 0) || 1;
          let acc = 0;
          for (const ln of lines) {
            const a = i + (j - i) * (acc / tot); acc += len(ln);
            const b = i + (j - i) * (acc / tot);
            const text = ln.replace(/[。]/g, '').replace(/[，、；：！？\s]+$/, '');
            if (text) out.push({ start: T(a), end: T(b), text });
          }
        }
        i = j + 1;
      }
    }
    for (let k = 0; k < out.length; k++) {
      const e = out[k], n = out[k + 1];
      if (e.end - e.start < 0.3) e.end = e.start + 0.3;
      if (n && e.end > n.start) e.end = Math.max(e.start + 0.05, n.start);
      if (n && n.start < e.start) n.start = e.start;
    }
    return out;
  }
  function ts(sec, hours) {
    let ms = Math.max(0, Math.round(sec * 1000));
    const h = Math.floor(ms / 3600000); ms -= h * 3600000;
    const m = Math.floor(ms / 60000); ms -= m * 60000;
    const s = Math.floor(ms / 1000); ms -= s * 1000;
    const p = (n, w = 2) => String(n).padStart(w, '0');
    return (hours ? p(h) + ':' : '') + p(m) + ':' + p(s) + ',' + p(ms, 3);
  }
  function toSRT(entries, mode, totalDur) {
    const last = entries.length ? entries[entries.length - 1].end : 0;
    const whole = mode === 'always' || (mode === 'auto' && Math.max(last, totalDur || 0) >= 3600);
    const H = sec => whole || (mode === 'per' && sec >= 3600);
    return entries.map(e => ts(e.start, H(e.start)) + ' --> ' + ts(e.end, H(e.end)) + '\n' + e.text).join('\n\n') + (entries.length ? '\n' : '');
  }
  root.SRTFMT = { normalize, clean, wrap, build, toSRT, ts, parseRules };
})(typeof window !== 'undefined' ? window : globalThis);
