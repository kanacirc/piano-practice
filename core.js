/*
 * 琴鍵闖關 — 核心邏輯（不碰畫面，瀏覽器與 Node 共用）
 *   1. 讀譜：MusicXML / MXL / MIDI → score
 *   2. 跟譜：Follower（自由彈）、TimedJudge（跟拍）
 *   3. 評分：analyze() → 六軸雷達 + 總分 + 等級 + 每小節明細
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.PianoCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
  const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
  const quantile = (a, q) => {
    if (!a.length) return 0;
    const s = [...a].sort((x, y) => x - y);
    const p = (s.length - 1) * q;
    const i = Math.floor(p);
    return s[i] + (s[Math.min(i + 1, s.length - 1)] - s[i]) * (p - i);
  };
  const median = (a) => quantile(a, 0.5);

  // ───────────────────────── XML ─────────────────────────

  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  const decodeEntities = (s) =>
    s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e) => {
      if (e[0] === '#') {
        const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return String.fromCodePoint(code);
      }
      return ENTITIES[e] ?? all;
    });

  /** 從頭掃到尾一次的簡單解析器；遇到沒關閉或不合法的標記直接報錯，不回頭重試 */
  function parseXml(src) {
    const doc = { name: '#doc', attrs: {}, children: [], text: '' };
    const stack = [doc];
    const tag = /<(\/?)([^\s/>!?=]+)((?:\s+[^\s=>/]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;
    const broken = () => new Error('這個 XML 檔案不完整或格式有誤。');
    const until = (mark, from) => {
      const end = src.indexOf(mark, from);
      if (end < 0) throw broken();
      return end;
    };
    let p = 0;
    while (p < src.length) {
      const top = stack[stack.length - 1];
      if (src[p] !== '<') {
        let end = src.indexOf('<', p);
        if (end < 0) end = src.length;
        top.text += decodeEntities(src.slice(p, end));
        p = end;
      } else if (src.startsWith('<!--', p)) p = until('-->', p + 4) + 3;
      else if (src.startsWith('<![CDATA[', p)) {
        const end = until(']]>', p + 9);
        top.text += src.slice(p + 9, end);
        p = end + 3;
      } else if (src.startsWith('<?', p)) p = until('?>', p + 2) + 2;
      else if (src.startsWith('<!', p)) {
        // DOCTYPE：有內部子集就先跳到 ]，再找結尾的 >
        const close = until('>', p);
        const sub = src.indexOf('[', p);
        p = sub >= 0 && sub < close ? until('>', until(']', sub)) + 1 : close + 1;
      } else {
        tag.lastIndex = p;
        const m = tag.exec(src);
        if (!m) throw broken();
        p = tag.lastIndex;
        if (m[1]) {
          if (stack.length > 1) stack.pop();
          continue;
        }
        const node = { name: m[2], attrs: {}, children: [], text: '' };
        for (const a of m[3].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) node.attrs[a[1]] = decodeEntities(a[2] ?? a[3] ?? '');
        top.children.push(node);
        if (!m[4]) stack.push(node);
      }
    }
    return doc;
  }

  const kid = (n, name) => n && n.children.find((c) => c.name === name);
  const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
  const txt = (n, name) => {
    const c = name ? kid(n, name) : n;
    return c ? c.text.trim() : '';
  };
  const num = (s, d = 0) => {
    const v = parseFloat(s);
    return Number.isFinite(v) ? v : d;
  };

  // ───────────────────────── MXL（zip）─────────────────────────

  async function inflateRaw(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function readZip(buffer) {
    const u8 = new Uint8Array(buffer);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let end = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65558); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { end = i; break; }
    }
    if (end < 0) throw new Error('這個 .mxl 檔案不完整，打不開。');
    const count = dv.getUint16(end + 10, true);
    let p = dv.getUint32(end + 16, true);
    const files = new Map();
    for (let i = 0; i < count; i++) {
      const method = dv.getUint16(p + 10, true);
      const size = dv.getUint32(p + 20, true);
      const nameLen = dv.getUint16(p + 28, true);
      const extraLen = dv.getUint16(p + 30, true);
      const commentLen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nameLen));
      const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
      const raw = u8.subarray(start, start + size);
      files.set(name, async () => (method === 0 ? raw : inflateRaw(raw)));
      p += 46 + nameLen + extraLen + commentLen;
    }
    return files;
  }

  function decodeText(buffer) {
    const u8 = new Uint8Array(buffer);
    if (u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder('utf-16le').decode(u8);
    if (u8[0] === 0xfe && u8[1] === 0xff) return new TextDecoder('utf-16be').decode(u8);
    return new TextDecoder('utf-8').decode(u8);
  }

  async function mxlToXml(buffer) {
    const files = await readZip(buffer);
    let path = null;
    const container = files.get('META-INF/container.xml');
    if (container) {
      const doc = parseXml(decodeText(await container()));
      path = kid(kid(kid(doc, 'container'), 'rootfiles'), 'rootfile')?.attrs['full-path'];
    }
    if (!path || !files.has(path)) {
      path = [...files.keys()].find((n) => /\.(musicxml|xml)$/i.test(n) && !n.startsWith('META-INF'));
    }
    if (!path) throw new Error('這個 .mxl 裡面找不到樂譜。');
    return decodeText(await files.get(path)());
  }

  // ───────────────────────── MusicXML ─────────────────────────

  /** 拍號不合理就回傳 null，由呼叫端沿用前一個 */
  const timeSig = (n, d) => (n >= 1 && n <= 64 && [1, 2, 4, 8, 16, 32, 64].includes(d) ? { num: n, den: d } : null);

  /** 一拍等於幾個四分音符：4/4 是 1、2/2 是 2、6/8 這類複拍子以附點四分音符為一拍（1.5） */
  const beatUnit = (n, d) => (d >= 8 && n > 3 && n % 3 === 0 ? 12 / d : 4 / d);

  const STEP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const DYN = { pppp: 1, ppp: 1, pp: 2, p: 3, mp: 4, mf: 5, f: 6, ff: 7, fff: 8, ffff: 8 };
  const BEAT_UNIT = { whole: 4, half: 2, quarter: 1, eighth: 0.5, '16th': 0.25 };

  function parsePart(part, handOf) {
    const out = [];
    let divisions = 1;
    let transpose = 0;
    let time = { num: 4, den: 4 };
    let ending = null;
    for (const mx of kids(part, 'measure')) {
      const m = {
        number: mx.attrs.number ?? String(out.length + 1),
        implicit: mx.attrs.implicit === 'yes',
        notes: [], tempos: [], dyns: [], len: 0,
        fwd: false, back: false, times: 0, endings: null,
      };
      let pos = 0;
      let last = 0;
      const sound = (s) => {
        if (!s) return;
        if (s.attrs.tempo) m.tempos.push({ off: pos, bpm: num(s.attrs.tempo, 100) });
        if (s.attrs.dacapo === 'yes') m.dacapo = true;
        if (s.attrs.dalsegno) m.dalsegno = true;
        if (s.attrs.segno) m.segno = true;
        if (s.attrs.coda) m.coda = true;
        if (s.attrs.tocoda) m.tocoda = true;
        if (s.attrs.fine) m.fine = true;
      };
      for (const el of mx.children) {
        if (el.name === 'attributes') {
          if (kid(el, 'divisions')) divisions = num(txt(el, 'divisions'), 1) || 1;
          const t = kid(el, 'time');
          if (t && kid(t, 'beats')) {
            const beats = txt(t, 'beats').split('+').reduce((s, v) => s + num(v), 0);
            time = timeSig(beats, num(txt(t, 'beat-type'), 4)) || time;
          }
          const tr = kid(el, 'transpose');
          if (tr) transpose = num(txt(tr, 'chromatic')) + 12 * num(txt(tr, 'octave-change'));
        } else if (el.name === 'backup') pos = Math.max(0, pos - num(txt(el, 'duration')) / divisions);
        else if (el.name === 'forward') pos += num(txt(el, 'duration')) / divisions;
        else if (el.name === 'sound') sound(el);
        else if (el.name === 'direction') {
          for (const dt of kids(el, 'direction-type')) {
            const metro = kid(dt, 'metronome');
            if (metro && kid(metro, 'per-minute') && !kid(el, 'sound')?.attrs.tempo) {
              const bpm = num(txt(metro, 'per-minute').replace(/[^\d.]/g, ' ').trim());
              const unit = (BEAT_UNIT[txt(metro, 'beat-unit')] ?? 1) * (kid(metro, 'beat-unit-dot') ? 1.5 : 1);
              if (bpm) m.tempos.push({ off: pos, bpm: bpm * unit });
            }
            m.mark ||= txt(dt, 'rehearsal');
            const dyn = kid(dt, 'dynamics')?.children[0]?.name;
            if (DYN[dyn]) m.dyns.push({ off: pos, level: DYN[dyn] });
          }
          sound(kid(el, 'sound'));
        } else if (el.name === 'barline') {
          const rep = kid(el, 'repeat');
          if (rep?.attrs.direction === 'forward') m.fwd = true;
          if (rep?.attrs.direction === 'backward') { m.back = true; m.times = num(rep.attrs.times, 0); }
          const end = kid(el, 'ending');
          if (end?.attrs.type === 'start') {
            ending = (end.attrs.number || '1').split(/[^\d]+/).filter(Boolean).map(Number);
          }
          if (ending) m.endings = ending;
          if (end && end.attrs.type !== 'start') ending = null;
        } else if (el.name === 'note') {
          if (kid(el, 'cue')) { if (!kid(el, 'chord')) pos += num(txt(el, 'duration')) / divisions; continue; }
          const grace = !!kid(el, 'grace');
          const dur = grace ? 0 : num(txt(el, 'duration')) / divisions;
          const onset = kid(el, 'chord') ? last : pos;
          const pitch = kid(el, 'pitch');
          if (pitch) {
            const midi = Math.round(
              (num(txt(pitch, 'octave'), 4) + 1) * 12 + (STEP[txt(pitch, 'step')] ?? 0) + num(txt(pitch, 'alter')) + transpose);
            const ties = kids(el, 'tie').map((t) => t.attrs.type);
            const notations = kids(el, 'notations').flatMap((n) => n.children);
            const orn = notations.find((n) => n.name === 'ornaments');
            m.notes.push({
              off: onset, dur, midi, grace,
              hand: handOf(num(txt(el, 'staff'), 1)),
              tieStart: ties.includes('start'), tieStop: ties.includes('stop'),
              arp: notations.some((n) => n.name === 'arpeggiate'),
              orn: !!orn && orn.children.some((c) => c.name !== 'accidental-mark'),
              fermata: notations.some((n) => n.name === 'fermata'),
            });
          }
          if (!kid(el, 'chord') && !grace) { last = pos; pos += dur; }
          else if (grace) last = pos;
        }
        m.len = Math.max(m.len, pos);
      }
      if (ending && !m.endings) m.endings = ending;
      m.num = time.num;
      m.den = time.den;
      out.push(m);
    }
    return out;
  }

  /** 依反覆記號、房子、D.C./D.S. 排出實際彈奏的小節順序 */
  function playOrder(ms, expand) {
    if (!expand) return ms.map((_, i) => i);
    const order = [];
    const limit = ms.length * 8 + 16;
    let start = 0;
    let pass = 1;
    let jumped = false;
    for (let i = 0; i < ms.length && order.length < limit; ) {
      const m = ms[i];
      // 離開最後一房就重新計次；start === i 代表是剛跳回來的，不能重設，否則會無限反覆
      if (!m.endings && i > 0 && ms[i - 1].endings && pass > 1 && start !== i) { pass = 1; start = i; }
      if (m.fwd && start !== i) { start = i; pass = 1; }
      if (m.endings && !jumped && !m.endings.includes(pass)) { i++; continue; }
      if (m.endings && jumped && m.back) { i++; continue; }
      order.push(i);
      if (jumped && m.fine) break;
      if (jumped && m.tocoda) {
        const c = ms.findIndex((x, k) => k > i && x.coda);
        if (c > 0) { i = c; continue; }
      }
      const times = m.times || (m.endings ? Math.max(...m.endings) + 1 : 2);
      if (m.back && !jumped) {
        if (pass < times) { pass++; i = start; continue; }
        pass = 1;
        start = i + 1;
      }
      if (!jumped && (m.dacapo || m.dalsegno)) {
        jumped = true;
        i = m.dacapo ? 0 : Math.max(0, ms.findIndex((x) => x.segno));
        continue;
      }
      i++;
    }
    return order;
  }

  function parseMusicXml(text, { expandRepeats = true } = {}) {
    const doc = parseXml(text.replace(/^\uFEFF/, ''));
    const root = kid(doc, 'score-partwise');
    if (!root) {
      if (kid(doc, 'score-timewise')) throw new Error('這份是 score-timewise 格式，請用 MuseScore 重新匯出成一般的 MusicXML。');
      throw new Error('這不是 MusicXML 樂譜。');
    }
    let parts = kids(root, 'part');
    if (!parts.length) throw new Error('這份樂譜裡沒有任何聲部。');

    const staves = (p) =>
      Math.max(1, ...kids(p, 'measure').slice(0, 4).flatMap((m) => kids(m, 'attributes')).map((a) => num(txt(a, 'staves'), 1)));
    const grand = parts.find((p) => staves(p) >= 2);
    if (grand) parts = [grand];
    const parsed = parts.map((p, i) => parsePart(p, grand ? (s) => (s >= 2 ? 'L' : 'R') : () => (i ? 'L' : 'R')));

    // 合併各聲部成一份「譜面小節」
    const written = parsed[0].map((m, i) => {
      const all = parsed.map((p) => p[i]).filter(Boolean);
      const nominal = (m.num * 4) / m.den;
      let len = Math.max(...all.map((x) => x.len));
      const partial = i === 0 || m.implicit || m.back || parsed[0][i - 1]?.back || i === parsed[0].length - 1;
      if (len <= 0 || (len < nominal && !partial)) len = nominal;
      return {
        ...m, len, nominal,
        notes: all.flatMap((x) => x.notes),
        tempos: all.flatMap((x) => x.tempos),
        dyns: all.flatMap((x) => x.dyns),
      };
    });

    const order = playOrder(written, expandRepeats);
    const measures = [];
    const raw = [];
    const tempos = [];
    const dyns = [];
    let beat = 0;
    order.forEach((w, idx) => {
      const m = written[w];
      measures.push({ beat, len: m.len, nominal: m.nominal, written: w, label: m.number, num: m.num, den: m.den, mark: m.mark || '' });
      for (const n of m.notes) raw.push({ ...n, beat: beat + n.off, m: idx, written: w });
      for (const t of m.tempos) tempos.push({ beat: beat + t.off, bpm: t.bpm });
      for (const d of m.dyns) dyns.push({ beat: beat + d.off, level: d.level });
      beat += m.len;
    });
    raw.sort((a, b) => a.beat - b.beat || a.midi - b.midi);

    const notes = [];
    const graces = [];
    const open = new Map();
    for (const n of raw) {
      if (n.grace) { graces.push({ beat: n.beat, midi: n.midi }); continue; }
      const held = open.get(n.midi);
      if (n.tieStop && held && Math.abs(held.beat + held.dur - n.beat) < 0.02) {
        held.dur += n.dur;
        if (!n.tieStart) open.delete(n.midi);
        continue;
      }
      const dup = notes.findLast((x) => x.midi === n.midi && Math.abs(x.beat - n.beat) < 0.001);
      if (dup) { dup.dur = Math.max(dup.dur, n.dur); continue; }
      const note = {
        beat: n.beat, dur: n.dur, midi: n.midi, hand: n.hand, m: n.m, written: n.written, off: n.off,
        arp: n.arp, orn: n.orn, fermata: n.fermata,
      };
      notes.push(note);
      if (n.tieStart) open.set(n.midi, note);
    }

    const credit = kids(root, 'credit').map((c) => txt(kid(c, 'credit-words'))).find(Boolean);
    const composer = kids(kid(root, 'identification'), 'creator').find((c) => c.attrs.type === 'composer');
    return finishScore({
      title: txt(kid(root, 'work'), 'work-title') || txt(root, 'movement-title') || credit || '',
      composer: composer ? txt(composer) : '',
      source: 'xml',
      notes, graces, measures, tempos, dyns,
      hasRepeat: playOrder(written, true).length !== written.length,
    });
  }

  // ───────────────────────── MIDI ─────────────────────────

  function parseMidi(buffer) {
    const dv = new DataView(buffer instanceof ArrayBuffer ? buffer : buffer.buffer, buffer.byteOffset || 0, buffer.byteLength);
    const tag = (p) => String.fromCharCode(dv.getUint8(p), dv.getUint8(p + 1), dv.getUint8(p + 2), dv.getUint8(p + 3));
    if (dv.byteLength < 14 || tag(0) !== 'MThd') throw new Error('這不是 MIDI 檔。');
    const nTracks = dv.getUint16(10);
    const ppq = dv.getUint16(12);
    if (!ppq) throw new Error('這個 MIDI 檔的時間設定有誤。');
    if (ppq & 0x8000) throw new Error('這個 MIDI 用的是影片時間碼格式，不支援。');
    const tempos = [];
    const sigs = [];
    const tracks = [];
    let title = '';
    let p = 8 + dv.getUint32(4);
    for (let t = 0; t < nTracks && p + 8 <= dv.byteLength; t++) {
      const size = dv.getUint32(p + 4);
      const isTrack = tag(p) === 'MTrk';
      p += 8;
      const end = Math.min(p + size, dv.byteLength);
      if (!isTrack) { p = end; t--; continue; }
      let tick = 0;
      let status = 0;
      const on = new Map();
      const notes = [];
      const vlq = () => {
        let v = 0;
        let b;
        do { b = dv.getUint8(p++); v = (v << 7) | (b & 0x7f); } while (b & 0x80 && p < end);
        return v;
      };
      while (p < end) {
        tick += vlq();
        let b = dv.getUint8(p);
        if (b & 0x80) { status = b; p++; } else b = status;
        if (b === 0xff) {
          const type = dv.getUint8(p++);
          const len = vlq();
          if (type === 0x51) tempos.push({ beat: tick / ppq, bpm: 6e7 / ((dv.getUint8(p) << 16) | dv.getUint16(p + 1)) });
          else if (type === 0x58) {
            const sig = timeSig(dv.getUint8(p), 2 ** dv.getUint8(p + 1));
            if (sig) sigs.push({ beat: tick / ppq, ...sig });
          }
          else if (type === 0x03 && !title) title = decodeText(dv.buffer.slice(dv.byteOffset + p, dv.byteOffset + p + len)).trim();
          p += len;
        } else if (b === 0xf0 || b === 0xf7) p += vlq();
        else {
          const kind = b & 0xf0;
          const ch = b & 0x0f;
          const d1 = dv.getUint8(p++);
          const d2 = kind === 0xc0 || kind === 0xd0 ? 0 : dv.getUint8(p++);
          if (ch === 9) continue;
          const key = ch * 128 + d1;
          if (kind === 0x80 || (kind === 0x90 && d2 === 0) || kind === 0x90) {
            const o = on.get(key);
            if (o) { o.dur = Math.max(0.05, tick / ppq - o.beat); on.delete(key); }
          }
          if (kind === 0x90 && d2 > 0) {
            const n = { beat: tick / ppq, dur: 0.25, midi: d1, ch };
            notes.push(n);
            on.set(key, n);
          }
        }
      }
      p = end;
      if (notes.length) tracks.push(notes);
    }
    if (!tracks.length) throw new Error('這個 MIDI 檔裡沒有音符。');

    // 分左右手：多軌看平均音高；單軌先看頻道，再不行就從中央 C 切開
    let groups = tracks;
    if (groups.length === 1) {
      const byCh = new Map();
      for (const n of tracks[0]) byCh.set(n.ch, [...(byCh.get(n.ch) || []), n]);
      if (byCh.size > 1) groups = [...byCh.values()];
    }
    if (groups.length > 1) {
      const top = groups.reduce((a, b) => (mean(a.map((n) => n.midi)) >= mean(b.map((n) => n.midi)) ? a : b));
      for (const g of groups) for (const n of g) n.hand = g === top ? 'R' : 'L';
    } else for (const n of groups[0]) n.hand = n.midi >= 60 ? 'R' : 'L';

    const seen = new Map();
    const notes = [];
    for (const n of groups.flat().sort((a, b) => a.beat - b.beat || a.midi - b.midi)) {
      const prev = seen.get(n.midi);
      if (prev && n.beat - prev.beat < 0.03) { prev.dur = Math.max(prev.dur, n.dur); continue; }
      seen.set(n.midi, n);
      notes.push(n);
    }
    const last = notes.reduce((m, n) => Math.max(m, n.beat + n.dur), 0);
    checkLength(last);
    sigs.sort((a, b) => a.beat - b.beat);
    if (!sigs.length || sigs[0].beat > 0) sigs.unshift({ beat: 0, num: 4, den: 4 });
    const measures = [];
    for (let beat = 0, s = 0; beat < last - 0.05; ) {
      while (s + 1 < sigs.length && sigs[s + 1].beat <= beat + 0.01) s++;
      const len = (sigs[s].num * 4) / sigs[s].den;
      measures.push({ beat, len, nominal: len, written: measures.length, label: String(measures.length + 1), num: sigs[s].num, den: sigs[s].den });
      beat += len;
    }
    let mi = 0;
    for (const n of notes) {
      while (mi + 1 < measures.length && n.beat >= measures[mi + 1].beat - 0.05) mi++;
      n.m = mi;
      n.written = mi;
      n.off = n.beat - measures[mi].beat;
    }
    return finishScore({ title, composer: '', source: 'midi', notes, graces: [], measures, tempos, dyns: [], hasRepeat: false });
  }

  const MAX_BEATS = 20000; // 每分鐘 100 拍約 3 小時，正常曲子碰不到
  function checkLength(beats) {
    if (!(beats >= 0 && beats <= MAX_BEATS)) throw new Error('這份樂譜長得不合理，檔案可能壞了。');
  }

  function finishScore(s) {
    if (!s.notes.length) throw new Error('這份樂譜裡沒有可以彈的音符。');
    const end = s.measures[s.measures.length - 1];
    checkLength(end.beat + end.len);
    s.tempos = s.tempos.filter((t) => t.bpm >= 5 && t.bpm <= 1000);
    s.tempos.sort((a, b) => a.beat - b.beat);
    s.tempoGuessed = !s.tempos.length;
    if (!s.tempos.length) s.tempos.push({ beat: 0, bpm: 96 });
    if (s.tempos[0].beat > 0) s.tempos.unshift({ beat: 0, bpm: s.tempos[0].bpm });
    s.dyns.sort((a, b) => a.beat - b.beat);
    s.notes.forEach((n, i) => { n.id = i; });
    return s;
  }

  /** 用譜上的段落記號（rehearsal mark）切段；不到兩段就回傳空陣列 */
  function sectionsOf(score) {
    const out = [];
    score.measures.forEach((m, i) => {
      if (!m.mark) return;
      if (out.length) out[out.length - 1].to = i - 1;
      out.push({ name: m.mark, from: i, to: score.measures.length - 1 });
    });
    return out.length > 1 ? out : [];
  }

  async function loadScore(buffer, options) {
    const u8 = new Uint8Array(buffer);
    if (u8[0] === 0x4d && u8[1] === 0x54 && u8[2] === 0x68 && u8[3] === 0x64) return { score: parseMidi(buffer), xml: null };
    const xml = u8[0] === 0x50 && u8[1] === 0x4b ? await mxlToXml(buffer) : decodeText(buffer);
    return { score: parseMusicXml(xml, options), xml };
  }

  // ───────────────────────── 練習範圍 ─────────────────────────

  function secondsMap(tempos) {
    const seg = [];
    let sec = 0;
    tempos.forEach((t, i) => {
      if (i) sec += ((t.beat - tempos[i - 1].beat) * 60) / tempos[i - 1].bpm;
      seg.push({ beat: t.beat, sec, bpm: t.bpm });
    });
    return (beat) => {
      let lo = 0;
      for (let i = seg.length - 1; i >= 0; i--) if (seg[i].beat <= beat + 1e-9) { lo = i; break; }
      return seg[lo].sec + ((beat - seg[lo].beat) * 60) / seg[lo].bpm;
    };
  }

  /** 從樂譜切出這次要彈的範圍；同時起音的音符會併成一個 event */
  function buildPiece(score, { hands = 'both', from = 0, to = score.measures.length - 1, speed = 1 } = {}) {
    const sec = secondsMap(score.tempos);
    const b0 = score.measures[from].beat;
    const b1 = score.measures[to].beat + score.measures[to].len;
    const t0 = sec(b0);
    const time = (beat) => (sec(beat) - t0) / speed;
    const inRange = (n) => n.beat >= b0 - 0.05 && n.beat < b1 - 0.02;
    const mine = score.notes.filter((n) => inRange(n) && (hands === 'both' || n.hand === hands));
    if (!mine.length) throw new Error('這個範圍裡沒有要彈的音，換個小節或換手試試。');
    const tol = score.source === 'midi' ? 0.08 : 0.001;

    const events = [];
    for (const n of mine) {
      let ev = events[events.length - 1];
      if (!ev || n.beat - ev.beat > tol) {
        let level = 0;
        for (const d of score.dyns) { if (d.beat > n.beat + 0.01) break; level = d.level; }
        ev = { i: events.length, beat: n.beat, t: time(n.beat), m: n.m, notes: [], pitches: new Map(), free: new Set(), level };
        events.push(ev);
      }
      if (ev.pitches.has(n.midi)) continue;
      ev.pitches.set(n.midi, ev.notes.length);
      ev.notes.push({ ...n, t: time(n.beat), end: time(n.beat + n.dur), ev: ev.i, k: ev.notes.length });
    }
    // 這些音彈了不算錯：裝飾音、顫音、以及沒選到的那隻手
    const allow = (beat, midi, span) => {
      for (const ev of events) if (Math.abs(ev.beat - beat) <= span && !ev.pitches.has(midi)) ev.free.add(midi);
    };
    for (const g of score.graces) if (inRange(g)) allow(g.beat, g.midi, 1);
    for (const n of mine) if (n.orn) for (let d = -2; d <= 2; d++) allow(n.beat, n.midi + d, Math.max(0.5, n.dur));
    const other = hands === 'both' ? [] : score.notes.filter((n) => inRange(n) && n.hand !== hands);
    for (const n of other) allow(n.beat, n.midi, 1.5);

    const bpm = score.tempos.findLast((t) => t.beat <= b0 + 0.01)?.bpm ?? score.tempos[0].bpm;
    return {
      events, hands, from, to, speed, time,
      ghost: other.map((n) => ({ ...n, t: time(n.beat), end: time(n.beat + n.dur) })),
      total: events.reduce((s, e) => s + e.notes.length, 0),
      bars: score.measures.slice(from, to + 1).map((m, i) => ({ ...m, idx: from + i, t: time(m.beat), tEnd: time(m.beat + m.len) })),
      bpm: bpm * speed,
      end: time(b1),
      noteEnd: Math.max(...events.flatMap((e) => e.notes.map((n) => n.end))),
    };
  }

  // ───────────────────────── 判定 ─────────────────────────

  /**
   * 節拍器空打時彈下第一個音，決定歌曲的 0 秒落在哪裡（單位都是秒）。
   * grid＝節拍器某一下的時間、step＝每下間隔、at＝第一個音在譜上的時間。
   * 離拍點夠近就對齊拍點，節拍器不中斷；太遠就以按下的時間為準。
   */
  function alignStart({ press, grid, step, at }) {
    const first = grid + (at % step);
    const want = first + Math.round((press - first) / step) * step;
    const snapped = Math.abs(press - want) <= Math.min(0.18, step * 0.3);
    return { start: (snapped ? want : press) - at, snapped };
  }

  const WINDOW = { PERFECT: 0.05, GREAT: 0.1, GOOD: 0.18, BAD: 0.3 };
  const judge = (dt, scale = 1) => {
    const a = Math.abs(dt) / scale;
    return a <= WINDOW.PERFECT ? 'PERFECT' : a <= WINDOW.GREAT ? 'GREAT' : a <= WINDOW.GOOD ? 'GOOD' : 'BAD';
  };

  /** 跟拍模式：譜的時間固定往前走，看每個音離拍點多遠 */
  class TimedJudge {
    constructor(piece) {
      this.piece = piece;
      this.hits = new Map();
      this.extras = [];
      this.missed = new Set();
      this.cursor = 0;
      this.byPitch = new Map();
      for (const ev of piece.events) for (const n of ev.notes) {
        if (!this.byPitch.has(n.midi)) this.byPitch.set(n.midi, []);
        this.byPitch.get(n.midi).push(n);
      }
    }
    noteOn(midi, t, vel) {
      let best = null;
      for (const n of this.byPitch.get(midi) || []) {
        if (this.hits.has(n.id) || this.missed.has(n.id)) continue;
        const d = Math.abs(t - n.t);
        if (d <= WINDOW.BAD && (!best || d < Math.abs(t - best.t))) best = n;
      }
      if (best) {
        this.hits.set(best.id, { t, vel, visit: best.ev });
        return { type: 'hit', note: best, dt: t - best.t, judge: judge(t - best.t) };
      }
      const ev = this.nearest(t);
      if (ev.free.has(midi)) return { type: 'free' };
      this.extras.push({ t, midi, vel, ev: ev.i });
      return { type: 'wrong', midi, ev: ev.i };
    }
    nearest(t) {
      const evs = this.piece.events;
      let lo = 0;
      let hi = evs.length - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (evs[mid].t < t) lo = mid + 1; else hi = mid; }
      return lo > 0 && t - evs[lo - 1].t < evs[lo].t - t ? evs[lo - 1] : evs[lo];
    }
    /** 回傳到時間 t 為止剛剛確定漏掉的音 */
    tick(t) {
      const out = [];
      const evs = this.piece.events;
      while (this.cursor < evs.length && evs[this.cursor].t + WINDOW.BAD < t) {
        for (const n of evs[this.cursor].notes) if (!this.hits.has(n.id)) { this.missed.add(n.id); out.push(n); }
        this.cursor++;
      }
      return out;
    }
    result() {
      return { mode: 'timed', hits: this.hits, extras: this.extras, reached: this.cursor - 1 };
    }
  }

  const COST = { wrong: 2.2, skip: 1.2, unfinished: 0.6, late: 0.7, restrike: 2, near: 3.5, back: 6.5, ahead: 9, free: 0.3 };
  const MAX_SKIP = 8;
  const NEAR = 8;
  // 即時位置：一次移動超過 REACH 個 event 就算「跳」，要連續幾個音都支持才跟過去
  const REACH = 3;
  const CONFIRM = { near: 3, far: 5 }; // near：退回 NEAR 個 event 以內，練習時最常見
  const ENTER = 0;
  const STAY = 1;
  const RESTRIKE = 2;

  /**
   * 自由彈模式：不管速度，靠音高找出「現在彈到譜的哪裡」。
   * 作法是 online Viterbi：狀態＝譜上第幾個 event，容許彈錯、漏音、停頓、退回重彈。
   * 彈的當下給即時位置；結束時回溯整條路徑，得到前後一致的對齊。
   *
   * 伴奏音型和變奏的旋律常常重複，試彈幾個音很容易剛好像別的小節，所以：
   * 遠距離的跳（back、ahead）代價很高；state 是目前最可能的位置，pos 是確認過、給畫面用的位置。
   */
  class Follower {
    constructor(piece) {
      this.piece = piece;
      const n = (this.n = piece.events.length);
      this.played = [];
      this.back = [];
      this.how = [];
      this.cost = new Float64Array(n);
      this.mask = new Int32Array(n);
      for (let j = 0; j < n; j++) this.cost[j] = Math.min(3, j * COST.skip);
      this.state = -1;
      this.pos = -1;
      this.doubt = 0;
      this.jump = -1;
      this.seeks = new Set();
    }
    /** 使用者指定從第 ev 個 event 開始彈；下一個音就從那裡接 */
    seek(ev) {
      this.jump = ev;
      this.pos = ev - 1;
      this.doubt = 0;
    }
    noteOn(midi, t, vel) {
      const { jump } = this;
      this.jump = -1;
      if (jump >= 0) this.seeks.add(this.played.length);
      const { n, cost, mask, piece } = this;
      const first = !this.played.length;
      const gap = first ? 0 : t - this.played[this.played.length - 1].t;
      const next = new Float64Array(n);
      const nextMask = new Int32Array(n);
      const back = new Int16Array(n);
      const how = new Uint8Array(n);
      const ease = gap > 1.2 ? 1 : 0;
      const late = clamp((gap - 0.08) / 0.1) * COST.late;
      let gBest = 0;
      for (let k = 1; k < n; k++) if (cost[k] < cost[gBest]) gBest = k;
      const leave = (k) => {
        let left = 0;
        for (let b = 0; b < piece.events[k].notes.length; b++) if (!(mask[k] & (1 << b))) left++;
        return Math.min(1.8, left * COST.unfinished);
      };

      for (let j = 0; j < n; j++) {
        const ev = piece.events[j];
        const bit = ev.pitches.has(midi) ? 1 << ev.pitches.get(midi) : 0;
        let c = Infinity;
        let from = -1;
        let type = ENTER;
        const take = (v, k, h) => { if (v < c) { c = v; from = k; type = h; } };
        if (jump >= 0) {
          const k = first ? -1 : gBest;
          if (bit) take(Math.min(8, Math.abs(j - jump) * COST.skip), k, ENTER);
          else if (j === jump) take(COST.wrong, k, ENTER);
        } else if (first) {
          if (bit) take(cost[j], -1, ENTER);
          else if (j === 0) take(COST.wrong, -1, ENTER);
        } else {
          if (bit && !(mask[j] & bit)) take(cost[j] + late, j, STAY);
          else take(cost[j] + (ev.free.has(midi) ? COST.free : COST.wrong), j, STAY);
          if (j > 0 && !bit) take(cost[j - 1] + leave(j - 1) + COST.wrong + 0.1, j - 1, ENTER);
          if (bit) {
            take(cost[j] + COST.restrike, j, RESTRIKE);
            for (let s = 0; s <= MAX_SKIP && j - 1 - s >= 0; s++) {
              const k = j - 1 - s;
              if (cost[k] < c) take(cost[k] + leave(k) + s * COST.skip, k, ENTER);
            }
            for (let k = j + 1; k <= j + NEAR && k < n; k++) take(cost[k] + COST.near - ease, k, ENTER);
            take(cost[gBest] + (gBest > j ? COST.back : COST.ahead) - ease, gBest, ENTER);
          }
        }
        next[j] = c;
        back[j] = from;
        how[j] = type;
        nextMask[j] = (type === STAY ? mask[from] : 0) | bit;
      }
      let best = 0;
      for (let j = 1; j < n; j++) if (next[j] < next[best]) best = j;
      const base = next[best];
      for (let j = 0; j < n; j++) next[j] -= base;

      this.cost = next;
      this.mask = nextMask;
      this.back.push(back);
      this.how.push(how);
      this.played.push({ midi, t, vel });
      this.state = best;

      const prev = jump >= 0 ? -1 : this.pos;
      const ev = piece.events[best];
      const need = best < prev && prev - best <= NEAR ? CONFIRM.near : CONFIRM.far;
      if (prev >= 0 && Math.abs(best - prev) > REACH && ++this.doubt < need) {
        return { type: 'unsure', ev: prev, prev, midi, note: null, jumpedBack: false, late: [] };
      }
      // 剛確認跳過來：前幾個沒把握的音，照現在的路徑補認
      const caught = this.doubt ? this.recent(this.doubt) : [];
      this.doubt = 0;
      this.pos = best;
      const fresh = how[best] !== STAY;
      const hit = ev.pitches.has(midi) && (fresh || !(mask[best] & (1 << ev.pitches.get(midi))));
      const from = caught.length ? Math.min(best, caught[0].ev) : best;
      return {
        type: hit ? 'hit' : ev.free.has(midi) ? 'free' : 'wrong',
        ev: best, prev, midi, late: caught, from,
        note: hit ? ev.notes[ev.pitches.get(midi)] : null,
        jumpedBack: prev >= 0 && (from < prev || (best === prev && how[best] === RESTRIKE)),
      };
    }
    /** 最後一個音之前的 count 個音，在目前最佳路徑上彈對了哪些 */
    recent(count) {
      const out = [];
      let j = this.state;
      for (let t = this.played.length - 1, c = 0; t > 0 && c < count; t--, c++) {
        j = this.back[t][j];
        const ev = this.piece.events[j];
        const k = ev.pitches.get(this.played[t - 1].midi);
        if (k !== undefined) out.unshift({ ev: j, note: ev.notes[k] });
      }
      return out;
    }
    /** 錯音沒有對應的譜，用前後彈對的音在時間上內插，推估它原本該是哪個 event */
    locate(x, visits) {
      const at = (v) => median([...v.got.values()].map((p) => p.t));
      const around = visits.filter((v) => v.got.size);
      const a = around.findLast((v) => at(v) <= x.t);
      const b = around.find((v) => at(v) > x.t);
      if (!a || !b || b.ev <= a.ev) return x.ev;
      const evs = this.piece.events;
      const want = evs[a.ev].t + ((x.t - at(a)) / (at(b) - at(a))) * (evs[b.ev].t - evs[a.ev].t);
      let best = a.ev;
      for (let j = a.ev; j <= b.ev; j++) if (Math.abs(evs[j].t - want) < Math.abs(evs[best].t - want)) best = j;
      return best;
    }
    get finished() {
      if (this.state !== this.n - 1 || this.pos !== this.state) return false;
      const need = this.piece.events[this.n - 1].notes.length;
      return this.mask[this.n - 1] === 2 ** need - 1;
    }
    result() {
      const T = this.played.length;
      const path = new Array(T);
      let j = this.state;
      for (let t = T - 1; t >= 0; t--) {
        path[t] = { j, how: this.how[t][j] };
        j = this.back[t][j];
      }
      const visits = [];
      const loose = [];
      path.forEach(({ j: s, how }, t) => {
        const p = this.played[t];
        const ev = this.piece.events[s];
        let v = visits[visits.length - 1];
        const seek = this.seeks.has(t);
        if (!v || how !== STAY) {
          v = { ev: s, got: new Map(), seek, restart: !seek && !!v && s < v.ev, restrike: how === RESTRIKE };
          visits.push(v);
        }
        const k = ev.pitches.get(p.midi);
        if (k !== undefined && !v.got.has(k)) v.got.set(k, p);
        else if (!ev.free.has(p.midi)) loose.push({ ...p, ev: s, visit: visits.length - 1 });
      });
      // 兩手沒對齊時，音的先後會跟譜對調；把「多出來的音」配回附近漏掉的同一個音
      const extras = [];
      for (const x of loose) {
        let fixed = false;
        for (let d = 1; d <= 2 && !fixed; d++) for (const vi of [x.visit - d, x.visit + d]) {
          const v = visits[vi];
          if (!v || Math.abs(v.ev - x.ev) > 2) continue;
          const k = this.piece.events[v.ev].pitches.get(x.midi);
          if (k !== undefined && !v.got.has(k)) { v.got.set(k, x); fixed = true; break; }
        }
        if (!fixed) extras.push({ ...x, ev: this.locate(x, visits) });
      }
      const hits = new Map();
      visits.forEach((v, vi) => {
        for (const [k, p] of v.got) hits.set(this.piece.events[v.ev].notes[k].id, { t: p.t, vel: p.vel, visit: vi });
      });
      return { mode: 'free', hits, extras, visits };
    }
  }

  // ───────────────────────── 評分 ─────────────────────────

  const AXES = [
    { key: 'pitch', name: '音準', weight: 35, about: '彈對的音、漏掉的音、多彈的音' },
    { key: 'rhythm', name: '節奏', weight: 20, about: '每個音離該出現的時間點多遠' },
    { key: 'flow', name: '流暢', weight: 15, about: '有沒有卡住、停頓、退回重彈' },
    { key: 'steady', name: '穩定', weight: 10, about: '速度有沒有忽快忽慢' },
    { key: 'sync', name: '齊奏', weight: 10, about: '和弦與左右手有沒有同時下鍵' },
    { key: 'touch', name: '力度', weight: 10, about: '輕重是否平均、有沒有跟上強弱記號' },
  ];
  const GRADES = [['SSS', 98], ['SS', 95], ['S', 90], ['A', 80], ['B', 70], ['C', 60], ['D', 50], ['F', 0]];
  const gradeOf = (total) => GRADES.find(([, min]) => total >= min)[0];

  const pitchScore = (hit, miss, wrong) => {
    const f1 = hit / (hit + 0.5 * (miss + wrong) || 1);
    return 100 * clamp(1 - 2.2 * (1 - f1));
  };

  /** 拍號的一拍當 1，這個位置落在拍子裡的哪裡（0＝正拍、0.5＝後半拍）；弱起小節從缺的那幾拍之後算 */
  function beatPhase(bar, beat) {
    const skip = bar.idx === 0 ? Math.max(0, bar.nominal - bar.len) : 0;
    const p = ((beat - bar.beat + skip) / beatUnit(bar.num, bar.den)) % 1;
    return p > 0.999 ? 0 : p;
  }

  /** t 離最近一個「拍子裡 phase 位置」差幾秒（正＝晚）。beats 是節拍器每一下的時間，由小到大 */
  function offBeat(beats, phase, t) {
    let lo = 0;
    let hi = beats.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (beats[mid] <= t) lo = mid; else hi = mid - 1; }
    const i = Math.min(lo, beats.length - 2);
    const step = beats[i + 1] - beats[i];
    const x = (t - beats[i]) / step - phase;
    return { e: (x - Math.round(x)) * step, step };
  }

  /** 同一個和弦隔拍補彈時，只看最後那一次按下的時間 */
  const lastTry = (times, step) => { const end = Math.max(...times); return times.filter((t) => end - t < step * 0.4); };

  function analyze(piece, result, { offset = 0 } = {}) {
    const { events } = piece;
    const { hits, extras, mode } = result;
    const free = mode === 'free';

    // 這次實際彈到的範圍
    let lo = 0;
    let hi = events.length - 1;
    const parts = []; // 自由彈可以點譜換位置：每次換位置是一段，段與段之間沒彈到的不算漏
    if (free) {
      let part = null;
      for (const v of result.visits || []) {
        if (v.seek) part = null;
        if (!v.got.size) continue;
        if (!part) parts.push(part = [v.ev, v.ev]);
        part[0] = Math.min(part[0], v.ev);
        part[1] = Math.max(part[1], v.ev);
      }
      if (!parts.length) hi = -1;
      else { lo = Math.min(...parts.map((p) => p[0])); hi = Math.max(...parts.map((p) => p[1])); }
    } else hi = Math.min(hi, result.reached);
    const range = events.slice(lo, hi + 1).filter((e) => !free || parts.some(([a, b]) => e.i >= a && e.i <= b));
    const complete = range.length > 0 && range.length === hi - lo + 1 && lo <= 1 && hi >= events.length - 2;
    const notes = range.flatMap((e) => e.notes);
    const got = notes.filter((n) => hits.has(n.id));
    const missCount = notes.length - got.length;
    const hitRate = notes.length ? got.length / notes.length : 0;

    // ── 時間：residual = 每個 event 早了或晚了多少秒
    const residual = new Map();
    const barStalls = new Map();
    let stalls = 0;
    let restarts = 0;
    let bias = 0;
    const lines = []; // 連續彈奏的片段，給「穩定」用
    const beatAt = (ev) => {
      const b = piece.bars.find((x) => x.idx === ev.m) || piece.bars[0];
      return Math.max(0.2, (b.tEnd - b.t) / b.len);
    };
    // 自由彈開節拍器：不管彈到哪裡，只看有沒有落在拍點上；接在拍點上的重彈和停頓都不扣分
    const beats = free && result.beats?.length > 1 ? result.beats : null;
    const onGrid = new Map();
    if (beats) {
      for (const [vi, v] of result.visits.entries()) {
        if (!v.got.size) continue;
        const ev = events[v.ev];
        const phase = beatPhase(piece.bars.find((b) => b.idx === ev.m) || piece.bars[0], ev.beat);
        const all = [...v.got.values()].map((p) => p.t);
        const y = median(lastTry(all, offBeat(beats, 0, all[0]).step));
        let at = offBeat(beats, phase, y);
        // 後半拍的音重彈時，從正拍進來也可以
        if (phase && (v.restart || v.restrike)) { const down = offBeat(beats, 0, y); if (Math.abs(down.e) < Math.abs(at.e)) at = down; }
        onGrid.set(vi, { ...at, y });
      }
      const all = [...onGrid.values()];
      const room = all.length ? Math.min(0.15, median(all.map((p) => p.step)) / 4) : 0;
      bias = all.length ? median(all.map((p) => p.e)) : 0;
      const fix = clamp(bias, -room, room);
      for (const p of all) { p.e -= fix; p.ok = Math.abs(p.e) <= Math.max(0.12, 0.2 * p.step); }
    }
    if (free) {
      let line = [];
      let prev = null;
      let moved = false;
      const raw = [];
      for (const [vi, v] of (result.visits || []).entries()) {
        const grid = onGrid.get(vi);
        if (grid?.ok) { /* 接在拍點上，不算 */ } else if (v.restart) restarts += 1;
        else if (v.restrike) restarts += 0.4;
        if (!v.got.size) { moved ||= v.seek; continue; }
        const pt = { ev: events[v.ev], vi, x: events[v.ev].t, y: grid?.y ?? median([...v.got.values()].map((p) => p.t)) };
        if (v.seek) moved = true;
        if (prev && (moved || v.ev <= prev.ev.i || v.ev > prev.ev.i + MAX_SKIP + 1)) { raw.push(line); line = []; }
        line.push(pt);
        prev = pt;
        moved = false;
      }
      raw.push(line);
      const ratios = raw.flatMap((l) => l.slice(1).map((p, i) => (p.y - l[i].y) / Math.max(0.01, p.x - l[i].x)));
      const pace = median(ratios) || 1;
      for (const l of raw) {
        let cur = [];
        l.forEach((p, i) => {
          const q = l[i - 1];
          if (q) {
            const want = (p.x - q.x) * pace;
            const held = q.ev.notes.some((n) => n.fermata);
            if (p.y - q.y > want * 1.8 + 0.35 && !held) {
              const grid = onGrid.get(p.vi);
              if (!grid?.ok || p.y - q.y - want > 4.5 * grid.step) { // 停超過四拍還是算停頓
                stalls++;
                barStalls.set(p.ev.m, (barStalls.get(p.ev.m) || 0) + 1);
              }
              lines.push(cur);
              cur = [];
            } else if (held) { lines.push(cur); cur = []; }
          }
          cur.push(p);
        });
        lines.push(cur);
      }
      // 每個點拿前後鄰居做區域線性迴歸，看它偏離「當下速度」多少，所以慢慢彈不會被扣分
      if (beats) for (const [vi, p] of onGrid) residual.set(result.visits[vi].ev, { e: p.e, beat: p.step });
      else for (const l of lines) l.forEach((p, i) => {
        const near = [];
        for (let k = Math.max(0, i - 5); k <= Math.min(l.length - 1, i + 5); k++) if (k !== i) near.push([l[k].x, l[k].y, 1 - Math.abs(k - i) / 7]);
        if (near.length < 3) return;
        const w = near.reduce((s, a) => s + a[2], 0);
        const mx = near.reduce((s, a) => s + a[0] * a[2], 0) / w;
        const my = near.reduce((s, a) => s + a[1] * a[2], 0) / w;
        const sxx = near.reduce((s, a) => s + a[2] * (a[0] - mx) ** 2, 0);
        const sxy = near.reduce((s, a) => s + a[2] * (a[0] - mx) * (a[1] - my), 0);
        const slope = sxx > 1e-6 ? sxy / sxx : pace;
        residual.set(p.ev.i, { e: p.y - (my + slope * (p.x - mx)), beat: beatAt(p.ev) * pace });
      });
    } else {
      const onset = [];
      for (const ev of range) {
        const ts = ev.notes.filter((n) => hits.has(n.id)).map((n) => hits.get(n.id).t);
        if (ts.length) onset.push({ ev, x: ev.t, y: median(ts) });
      }
      bias = median(onset.map((p) => p.y - p.x));
      const fix = clamp(bias, -0.15, 0.15); // 固定的延遲（藍牙、喇叭）不算在節奏頭上
      for (const p of onset) residual.set(p.ev.i, { e: p.y - p.x - fix, beat: beatAt(p.ev) });
      lines.push(onset);
    }
    // 前後彈對的音隔了 1.5 拍以上、中間卻有該彈的音＝音樂斷了一次；快速音群漏一個不算
    let gaps = 0;
    let lastGood = null;
    let skipped = false;
    for (const ev of range) {
      if (ev.notes.filter((n) => hits.has(n.id)).length < ev.notes.length / 2) { skipped = true; continue; }
      if (skipped && ev.beat - (lastGood ? lastGood.beat : range[0].beat - 1) >= 1.5) gaps++;
      lastGood = ev;
      skipped = false;
    }
    if (skipped) gaps++;
    const timingCredit = ({ e, beat }) => {
      const a = Math.abs(e);
      const t0 = Math.max(0.025, 0.03 * beat);
      const t1 = Math.max(0.15, 0.2 * beat);
      return clamp(1 - (a - t0) / (t1 - t0));
    };
    const rel = clamp(hitRate / 0.6);
    const axes = {};

    axes.pitch = pitchScore(got.length, missCount, extras.length);

    const credits = range.map((ev) => residual.get(ev.i)).filter(Boolean).map(timingCredit);
    axes.rhythm = credits.length >= 4 ? 100 * mean(credits) * rel : null;

    // ── 流暢
    const barsIn = range.length ? range[range.length - 1].m - range[0].m + 1 : 0;
    const trouble = (stalls + 1.5 * restarts + 0.6 * gaps) / Math.max(8, barsIn);
    axes.flow = range.length ? 100 * Math.exp(-2.5 * trouble) * (free ? rel : hitRate) : 0;

    // ── 穩定：每兩拍量一次速度，看速度的離散程度
    const slopes = [];
    for (const l of lines) for (let i = 0, k = 0; i < l.length; i++) {
      while (k < l.length && l[k].ev.beat - l[i].ev.beat < 2) k++;
      if (k >= l.length) break;
      const r = (l[k].y - l[i].y) / (l[k].x - l[i].x);
      if (r > 0) slopes.push(Math.log(r));
    }
    const spreadOf = (a) => (quantile(a, 0.9) - quantile(a, 0.1)) / 2.56;
    axes.steady = slopes.length >= 5 ? 100 * clamp(1 - (spreadOf(slopes) - 0.03) / 0.25) * rel : null;

    // ── 齊奏
    const spreads = [];
    for (const ev of range) {
      if (ev.notes.length < 2 || ev.notes.some((n) => n.arp)) continue;
      const hs = ev.notes.map((n) => hits.get(n.id)).filter(Boolean);
      const last = Math.max(...hs.map((h) => h.visit));
      let ts = hs.filter((h) => h.visit === last).map((h) => h.t);
      if (beats && ts.length) ts = lastTry(ts, onGrid.get(last)?.step ?? 0.6);
      if (ts.length >= 2) spreads.push(Math.max(...ts) - Math.min(...ts));
    }
    axes.sync = spreads.length >= 3 ? 100 * mean(spreads.map((s) => clamp(1 - (s - 0.03) / 0.12))) * rel : null;

    // ── 力度
    const vels = got.map((n) => hits.get(n.id).vel);
    if (got.length >= 8 && Math.max(...vels) - Math.min(...vels) > 1) {
      const c = [];
      for (const hand of ['R', 'L']) {
        const vs = got.filter((n) => n.hand === hand).map((n) => hits.get(n.id).vel);
        vs.forEach((v, i) => {
          const around = vs.slice(Math.max(0, i - 4), i + 5);
          if (around.length >= 4) c.push(clamp(1 - (Math.abs(v - median(around)) - 8) / 32));
        });
      }
      let touch = c.length ? mean(c) : 1;
      const levels = new Map();
      for (const ev of range) if (ev.level) for (const n of ev.notes) if (hits.has(n.id)) {
        levels.set(ev.level, [...(levels.get(ev.level) || []), hits.get(n.id).vel]);
      }
      const groups = [...levels].filter(([, v]) => v.length >= 4).sort((a, b) => a[0] - b[0]);
      if (groups.length >= 2) {
        const steps = groups.slice(1).map(([lv, v], i) => (mean(v) - mean(groups[i][1])) / (5 * (lv - groups[i][0])));
        touch = 0.6 * touch + 0.4 * mean(steps.map((s) => clamp(s)));
      }
      axes.touch = 100 * touch * rel;
    } else axes.touch = null;

    // ── 總分：沒有資料的軸不列入。音彈錯了或一直重來，其他軸再高也救不回來
    let sum = 0;
    let weight = 0;
    for (const a of AXES) if (axes[a.key] !== null) { sum += axes[a.key] * a.weight; weight += a.weight; }
    const total = range.length ? Math.min(sum / weight, axes.pitch + 10, axes.flow + 35) : 0;

    // ── 判定數與最長連擊
    const counts = { PERFECT: 0, GREAT: 0, GOOD: 0, BAD: 0, MISS: missCount, WRONG: extras.length };
    const verdict = new Map();
    const wrongAt = new Map();
    for (const x of extras) wrongAt.set(x.ev, (wrongAt.get(x.ev) || 0) + 1);
    let combo = 0;
    let maxCombo = 0;
    for (const ev of range) {
      const r = residual.get(ev.i);
      if (wrongAt.has(ev.i)) combo = 0;
      for (const n of ev.notes) {
        const h = hits.get(n.id);
        let v = 'MISS';
        if (h) {
          if (!free) v = judge(h.t - n.t - offset);
          else v = r ? judge(r.e, Math.max(1, r.beat / 0.6)) : 'GREAT';
          counts[v]++;
        }
        verdict.set(n.id, v);
        combo = v === 'MISS' || v === 'BAD' ? 0 : combo + 1;
        maxCombo = Math.max(maxCombo, combo);
      }
    }

    // ── 每小節
    const bars = piece.bars.map((b) => {
      const evs = range.filter((e) => e.m === b.idx);
      const ns = evs.flatMap((e) => e.notes);
      const hit = ns.filter((n) => hits.has(n.id)).length;
      const wrong = evs.reduce((s, e) => s + (wrongAt.get(e.i) || 0), 0);
      const rs = evs.map((e) => residual.get(e.i)).filter(Boolean);
      const stall = barStalls.get(b.idx) || 0;
      if (!ns.length) return { idx: b.idx, label: b.label, score: null, miss: 0, wrong: 0, stall, drift: 0 };
      const p = pitchScore(hit, ns.length - hit, wrong);
      const r = rs.length ? 100 * mean(rs.map(timingCredit)) * clamp(hit / ns.length / 0.6) : p;
      return {
        idx: b.idx, label: b.label, miss: ns.length - hit, wrong, stall,
        drift: rs.length ? mean(rs.map((x) => x.e)) : 0,
        score: Math.round(clamp(0.65 * p + 0.35 * r - 15 * stall, 0, 100)),
      };
    });
    const weak = weakest(bars);

    const pace = lines.flatMap((l) => (l.length > 1 ? [[l[l.length - 1].x - l[0].x, l[l.length - 1].y - l[0].y]] : []));
    const px = pace.reduce((s, p) => s + p[0], 0);
    const py = pace.reduce((s, p) => s + p[1], 0);
    const rounded = Object.fromEntries(Object.entries(axes).map(([k, v]) => [k, v === null ? null : Math.round(v)]));
    const report = {
      mode, metro: !!beats, total: Math.floor(total * 10) / 10, grade: gradeOf(total), axes: rounded, counts, maxCombo, verdict, bars, weak,
      notes: notes.length, hits: got.length, stalls, gaps, restarts: Math.round(restarts), complete,
      fullCombo: complete && missCount === 0 && extras.length === 0 && counts.BAD === 0,
      reachedBar: range.length ? piece.bars.find((b) => b.idx === range[range.length - 1].m)?.label : null,
      bias: Math.round(bias * 1000), bpm: Math.round(py > 0 ? (piece.bpm * px) / py : piece.bpm),
      wrongNotes: extras,
    };
    report.tips = tipsFor(report);
    return report;
  }

  function weakest(bars) {
    const ok = bars.filter((b) => b.score !== null);
    if (!ok.length) return null;
    const worst = ok.reduce((a, b) => (b.score < a.score ? b : a));
    if (worst.score >= 85) return null;
    let a = bars.indexOf(worst);
    let b = a;
    while (b - a < 3) {
      const l = bars[a - 1]?.score ?? 101;
      const r = bars[b + 1]?.score ?? 101;
      if (Math.min(l, r) >= 85) break;
      if (l <= r) a--; else b++;
    }
    return { from: bars[a].idx, to: bars[b].idx, labelFrom: bars[a].label, labelTo: bars[b].label };
  }

  function tipsFor(r) {
    const tips = [];
    const { axes } = r;
    if (!r.hits) return ['沒有收到對得上譜的音。確認琴有連上，選的曲子也對。'];
    if (r.weak) {
      const span = r.weak.labelFrom === r.weak.labelTo ? `第 ${r.weak.labelFrom} 小節` : `第 ${r.weak.labelFrom}–${r.weak.labelTo} 小節`;
      tips.push(`${span}失分最多，先放慢單獨練這一段。`);
    }
    const low = AXES.filter((a) => axes[a.key] !== null && axes[a.key] < 85).sort((a, b) => axes[a.key] - axes[b.key]);
    for (const a of low.slice(0, 2)) {
      if (a.key === 'pitch') tips.push(`漏 ${r.counts.MISS} 個音、多彈 ${r.counts.WRONG} 個音。先把音彈對，再加速度。`);
      if (a.key === 'rhythm') tips.push(r.metro ? '有些音沒落在拍點上，先聽幾拍，或把速度放慢再跟。' : '音的長短不夠準，開節拍器、邊數拍子邊彈。');
      if (a.key === 'flow') tips.push(r.metro && r.stalls + r.restarts > 0 ? `有 ${r.stalls + r.restarts} 次重彈或停頓沒接回拍點，等到下一拍再進來。` : r.stalls + r.restarts > 0 ? `停頓 ${r.stalls} 次、退回重彈 ${r.restarts} 次。彈錯先別回頭，練習把整段彈完。` : `有 ${r.gaps} 個地方斷掉沒彈到，先降速度讓手跟得上。`);
      if (a.key === 'steady') tips.push('速度忽快忽慢，通常是簡單的地方衝、難的地方拖。');
      if (a.key === 'sync') tips.push('和弦或兩手沒有同時下鍵，放慢到能一起按下去為止。');
      if (a.key === 'touch') tips.push('有些音突然特別大聲或特別小聲，注意手指力道與強弱記號。');
    }
    if (!tips.length) tips.push(r.total >= 95 ? '非常漂亮。可以加快速度，或挑戰下一首。' : '整體很穩，再磨一下細節就能往上一級。');
    return tips;
  }

  // ───────────────────────── 模擬彈奏（示範與測試用）─────────────────────────

  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function simulate(piece, o = {}) {
    const { seed = 1, jitter = 0, spread = 0, miss = 0, wrong = 0, velSd = 0, pace = 1, wobble = 0, latency = 0, restarts = [], stalls = [] } = o;
    const r = rng(seed);
    const gauss = () => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
    const out = [];
    let shift = latency;
    let drift = 0;
    const play = (ev) => {
      const at = ev.t * pace + shift + drift + gauss() * jitter;
      for (const n of ev.notes) {
        if (r() < miss) continue;
        const bad = r() < wrong;
        const base = ev.level ? 38 + ev.level * 7 : 68;
        out.push({
          t: at + Math.abs(gauss()) * spread,
          midi: bad ? n.midi + (r() < 0.5 ? 1 : -1) : n.midi,
          vel: Math.round(clamp(base + (n.hand === 'R' ? 6 : 0) + gauss() * velSd, 1, 127)),
          dur: (n.end - n.t) * pace,
        });
      }
    };
    const evs = piece.events;
    for (let i = 0; i < evs.length; i++) {
      if (i && wobble) drift += (evs[i].t - evs[i - 1].t) * wobble * Math.sin(i / 5);
      if (stalls.includes(i)) shift += 1.5;
      play(evs[i]);
      const back = restarts.find((x) => x.at === i);
      if (back) {
        const to = Math.max(0, i - back.by);
        shift += (evs[i].t - evs[to].t) * pace + 1.2;
        for (let k = to; k <= i; k++) play(evs[k]);
      }
    }
    return out.sort((a, b) => a.t - b.t);
  }

  return {
    alignStart, beatPhase, offBeat, sectionsOf, beatUnit, parseXml, parseMusicXml, parseMidi, loadScore, buildPiece, secondsMap, playOrder,
    TimedJudge, Follower, analyze, gradeOf, judge, simulate, AXES, GRADES, WINDOW,
  };
});
