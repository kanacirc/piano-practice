// 執行：node --test D:\test\piano-practice\test\core.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const C = require('../core.js');
require('../songs.js');
const songs = globalThis.PianoSongs;

const load = (i) => C.parseMusicXml(songs[i].xml);
const free = (piece, perf) => {
  const f = new C.Follower(piece);
  for (const p of perf) f.noteOn(p.midi, p.t, p.vel);
  return C.analyze(piece, f.result());
};
const timed = (piece, perf) => {
  const j = new C.TimedJudge(piece);
  for (const p of perf) { j.tick(p.t); j.noteOn(p.midi, p.t, p.vel); }
  j.tick(1e9);
  return C.analyze(piece, j.result());
};
const show = (name, r) => console.log(name.padEnd(26), r.grade.padEnd(4), String(r.total).padEnd(6), JSON.stringify(r.axes), JSON.stringify(r.counts), `停${r.stalls} 退${r.restarts}`);
const avg = (fn, n = 12) => { let s = 0; for (let i = 1; i <= n; i++) s += fn(i); return s / n; };

const wrap = (body, head = '') => `<?xml version="1.0"?><!DOCTYPE score-partwise PUBLIC "x" "y"><score-partwise><part-list/>${head}<part id="P1">${body}</part></score-partwise>`;
const N = (step, oct, dur, extra = '') => `<note><pitch><step>${step}</step><octave>${oct}</octave></pitch><duration>${dur}</duration>${extra}</note>`;
const ATTR = '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>';

test('內建曲：小節長度與音符數正確', () => {
  const want = [[12, 4], [16, 4], [16, 3]];
  songs.forEach((s, i) => {
    const sc = load(i);
    assert.equal(sc.measures.length, want[i][0], sc.title);
    for (const m of sc.measures) assert.equal(m.len, want[i][1], `${sc.title} 第 ${m.label} 小節`);
    for (const h of ['R', 'L']) for (const m of sc.measures.keys()) assert.ok(sc.notes.some((n) => n.hand === h && n.m === m));
  });
});

test('反覆記號與一二房', () => {
  const xml = wrap(`<measure number="1">${ATTR}${N('C', 4, 4)}</measure>
    <measure number="2"><barline location="left"><ending number="1" type="start"/></barline>${N('D', 4, 4)}<barline location="right"><ending number="1" type="stop"/><repeat direction="backward"/></barline></measure>
    <measure number="3"><barline location="left"><ending number="2" type="start"/></barline>${N('E', 4, 4)}<barline location="right"><ending number="2" type="stop"/></barline></measure>
    <measure number="4">${N('F', 4, 4)}</measure>`);
  const s = C.parseMusicXml(xml);
  assert.deepEqual(s.measures.map((m) => m.label), ['1', '2', '1', '3', '4']);
  assert.equal(s.hasRepeat, true);
  assert.equal(C.parseMusicXml(xml, { expandRepeats: false }).measures.length, 4);
});

test('連續兩段反覆，後段緊接在前段二房之後', () => {
  const bar = (n, left, right) => `<measure number="${n}">${n === 1 ? ATTR : ''}<barline location="left">${left}</barline>${N('C', 4, 4)}<barline location="right">${right}</barline></measure>`;
  const end = (k, type) => `<ending number="${k}" type="${type}"/>`;
  const back = '<repeat direction="backward"/>';
  const fwd = '<repeat direction="forward"/>';
  const s = C.parseMusicXml(wrap([
    bar(1, fwd, ''), bar(2, end(1, 'start'), end(1, 'stop') + back), bar(3, end(2, 'start'), end(2, 'stop')),
    bar(4, fwd, ''), bar(5, end(1, 'start'), end(1, 'stop') + back), bar(6, end(2, 'start'), end(2, 'stop')), bar(7, '', ''),
  ].join('')));
  assert.equal(s.measures.map((m) => m.label).join(''), '121345467');
});

test('快速音群漏一個音不算中斷，整小節沒彈才算', () => {
  // 每小節換一個八度，否則「漏掉」跟「退回重彈」的音高會一模一樣，無從分辨
  const run16 = (oct) => Array.from({ length: 16 }, (_, i) => `<note><pitch><step>${'CDEFGAB'[i % 7]}</step><octave>${oct}</octave></pitch><duration>1</duration></note>`).join('');
  const attr = '<attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>';
  const piece = C.buildPiece(C.parseMusicXml(wrap([1, 2, 3, 4].map((n) => `<measure number="${n}">${n === 1 ? attr : ''}${run16(n + 1)}</measure>`).join(''))));
  const perf = C.simulate(piece, { velSd: 3 });
  for (const run of [timed, free]) {
    assert.equal(run(piece, perf.filter((_, i) => i !== 10 && i !== 30)).gaps, 0);
    assert.equal(run(piece, perf.filter((_, i) => i < 16 || i >= 28)).gaps, 1);
  }
});

test('連結線併成一個音，和弦與 backup 時間正確', () => {
  const s = C.parseMusicXml(wrap(`<measure number="1">${ATTR}${N('C', 4, 4, '<tie type="start"/>')}<backup><duration>4</duration></backup>${N('E', 3, 2)}<note><chord/><pitch><step>G</step><octave>3</octave></pitch><duration>2</duration></note>${N('F', 3, 2)}</measure>
    <measure number="2">${N('C', 4, 4, '<tie type="stop"/>')}</measure>`));
  assert.deepEqual(s.notes.map((n) => [n.beat, n.midi, n.dur]), [[0, 52, 2], [0, 55, 2], [0, 60, 8], [2, 53, 2]]);
});

test('彈下第一個音：靠近拍點就對齊，太遠就以按下為準', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
  const go = (press, at = 0, step = 0.5) => C.alignStart({ press, grid: 10, step, at });
  for (const press of [12, 12.1, 11.9]) { near(go(press).start, 12); assert.ok(go(press).snapped); }
  near(go(12.24).start, 12.24);
  assert.equal(go(12.24).snapped, false);
  // 第一個音在第二拍：按在拍點上，0 秒要往前推一拍
  near(go(12.05, 0.5).start, 11.5);
  // 第一個音在後半拍（0.25）：要對到拍點之間，不是拍點上
  near(go(12.27, 0.25).start, 12);
  // 很快的速度容許範圍要跟著縮小
  assert.equal(go(12.08, 0, 0.2).snapped, false);
});

test('段落記號切段，中途換拍號', () => {
  const mark = (t) => `<direction><direction-type><rehearsal>${t}</rehearsal></direction-type></direction>`;
  const three = '<attributes><time><beats>3</beats><beat-type>4</beat-type></time></attributes>';
  const s = C.parseMusicXml(wrap(`<measure number="1">${ATTR}${mark('主題')}${N('C', 4, 4)}</measure><measure number="2">${N('C', 4, 4)}</measure><measure number="3">${three}${mark('變奏')}${N('D', 4, 3)}</measure>`));
  assert.deepEqual(C.sectionsOf(s), [{ name: '主題', from: 0, to: 1 }, { name: '變奏', from: 2, to: 2 }]);
  assert.deepEqual(s.measures.map((m) => m.len), [4, 4, 3]);
  assert.deepEqual(C.sectionsOf(load(0)), []);
});

test('BPM 的一拍：複拍子用附點音符', () => {
  const want = { '4/4': 1, '3/4': 1, '2/2': 2, '6/8': 1.5, '9/8': 1.5, '3/8': 0.5, '6/4': 1, '12/16': 0.75 };
  for (const [sig, unit] of Object.entries(want)) assert.equal(C.beatUnit(...sig.split('/').map(Number)), unit, sig);
});

test('壞檔會很快報錯，不會卡住', () => {
  const quick = (fn, re) => { const t = performance.now(); assert.throws(fn, re); assert.ok(performance.now() - t < 500); };
  quick(() => C.parseMusicXml('<!--'.repeat(200000)), /不完整/);
  quick(() => C.parseMusicXml('<!DOCTYPE ' + '[]'.repeat(200000)), /不完整/);
  quick(() => C.parseMusicXml('<a b="'.repeat(200000)), /不完整/);
  quick(() => C.parseMusicXml('https://example.com/x'), /不是 MusicXML/);
  quick(() => C.parseMusicXml(wrap(`<measure number="1">${ATTR}${N('C', 4, 1e12)}</measure>`)), /不合理/);
  const midi = (...ev) => { const b = [...ev, 0, 0xff, 0x2f, 0]; return Uint8Array.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, b.length, ...b]).buffer; };
  // 拍號 0/4 與 4/2^255 都要忽略，當 4/4
  for (const sig of [[0, 2], [4, 255]]) assert.equal(C.parseMidi(midi(0, 0xff, 0x58, 4, ...sig, 24, 8, 0, 0x90, 60, 80, 96, 0x80, 60, 0)).measures[0].len, 4);
  quick(() => C.parseMidi(midi(0xff, 0xff, 0xff, 0x7f, 0x90, 60, 80, 96, 0x80, 60, 0)), /不合理/);
  const odd = C.parseMusicXml(wrap(`<measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>1000000000</beat-type></time></attributes>${N('C', 4, 4)}</measure>`));
  assert.equal(odd.measures[0].den, 4);
});

test('DOCTYPE 內部子集與 CDATA', () => {
  const d = C.parseXml('<!DOCTYPE a [ <!ENTITY x "y"> ]><a k="1&amp;2"><![CDATA[<b>]]><c/></a>');
  assert.equal(d.children[0].attrs.k, '1&2');
  assert.equal(d.children[0].text, '<b>');
  assert.equal(d.children[0].children[0].name, 'c');
});

test('MXL 解壓', async () => {
  const xml = Buffer.from(songs[0].xml);
  const data = zlib.deflateRawSync(xml);
  const name = Buffer.from('score.xml');
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt16LE(name.length, 26);
  const cen = Buffer.alloc(46); cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(8, 10); cen.writeUInt32LE(data.length, 20); cen.writeUInt32LE(xml.length, 24); cen.writeUInt16LE(name.length, 28);
  const off = 30 + name.length + data.length;
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(off, 16);
  const zip = Buffer.concat([local, name, data, cen, name, end]);
  const { score } = await C.loadScore(zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.length));
  assert.equal(score.title, '小星星');
});

test('MIDI：兩軌分左右手、速度與小節', () => {
  const trk = (b) => { const h = Buffer.alloc(8); h.write('MTrk'); h.writeUInt32BE(b.length, 4); return Buffer.concat([h, Buffer.from(b)]); };
  const head = Buffer.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 3, 0, 96]);
  const file = Buffer.concat([head,
    trk([0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, 0, 0xff, 0x58, 4, 3, 2, 24, 8, 0, 0xff, 0x2f, 0]),
    trk([0, 0x90, 72, 80, 96, 72, 0, 0, 74, 80, 0x81, 0x40, 74, 0, 0, 76, 80, 96, 76, 0, 0, 0xff, 0x2f, 0]),
    trk([0, 0x91, 48, 80, 0x82, 0x20, 0x81, 48, 0, 0, 0xff, 0x2f, 0])]);
  const s = C.parseMidi(file.buffer.slice(file.byteOffset, file.byteOffset + file.length));
  assert.equal(s.tempos[0].bpm, 120);
  assert.deepEqual(s.notes.map((n) => [n.beat, n.midi, n.hand, n.m]), [[0, 48, 'L', 0], [0, 72, 'R', 0], [1, 74, 'R', 0], [3, 76, 'R', 1]]);
  assert.equal(s.measures.length, 2);
});

test('完美彈奏兩種模式都是 SSS', () => {
  songs.forEach((_, i) => {
    const piece = C.buildPiece(load(i));
    const perf = C.simulate(piece, { velSd: 3 });
    for (const [n, r] of [['跟拍', timed(piece, perf)], ['自由', free(piece, perf)]]) {
      show(`完美 ${n} #${i}`, r);
      assert.equal(r.grade, 'SSS');
      assert.equal(r.counts.MISS + r.counts.WRONG, 0);
      assert.ok(r.fullCombo);
    }
  });
});

test('程度越差分數越低，而且落在合理的等級', () => {
  // 最後兩組數字是平均總分的範圍：跟拍、自由彈（只看音準，所以比較高）
  const levels = [
    ['高手', { jitter: 0.015, spread: 0.01, velSd: 6 }, [97, 100], [97, 100]],
    ['熟練', { jitter: 0.035, spread: 0.02, miss: 0.01, wrong: 0.01, velSd: 9 }, [88, 99], [92, 100]],
    ['普通', { jitter: 0.06, spread: 0.035, miss: 0.04, wrong: 0.04, velSd: 13 }, [74, 92], [80, 94]],
    ['生疏', { jitter: 0.1, spread: 0.06, miss: 0.12, wrong: 0.1, velSd: 18 }, [50, 74], [62, 82]],
  ];
  songs.forEach((_, i) => {
    const piece = C.buildPiece(load(i));
    for (const [mode, run] of [['跟拍', timed], ['自由', free]]) {
      let prev = 101;
      for (const [name, o, ...ranges] of levels) {
        const [lo, hi] = ranges[mode === '跟拍' ? 0 : 1];
        show(`${name} ${mode} #${i}`, run(piece, C.simulate(piece, { ...o, seed: 3 })));
        const s = avg((seed) => run(piece, C.simulate(piece, { ...o, seed })).total);
        assert.ok(s < prev, `${name} 應低於上一級`);
        assert.ok(s >= lo && s <= hi, `${name} ${mode} #${i} 平均 ${s.toFixed(1)} 不在 ${lo}–${hi}`);
        prev = s;
      }
    }
  });
});

test('亂彈與完全沒彈都是 F', () => {
  const piece = C.buildPiece(load(2));
  const junk = (seed) => C.simulate(piece, { seed, jitter: 0.1 }).map((p, i) => ({ ...p, midi: 48 + ((i * 7919 + seed * 31) % 36) }));
  for (const run of [timed, free]) {
    const r = run(piece, junk(1));
    show('亂彈', r);
    assert.equal(r.grade, 'F');
    assert.equal(run(piece, []).grade, 'F');
  }
});

test('自由彈：整首放慢一半不扣節奏與穩定', () => {
  const piece = C.buildPiece(load(1));
  const r = free(piece, C.simulate(piece, { pace: 2, jitter: 0.015, velSd: 4 }));
  show('放慢兩倍', r);
  assert.ok(r.total >= 95);
  assert.ok(Math.abs(r.bpm - 56) <= 1);
});

test('自由彈：退回重彈與停頓能跟上，不影響總分', () => {
  songs.forEach((_, i) => {
    const piece = C.buildPiece(load(i));
    const r = free(piece, C.simulate(piece, { jitter: 0.01, velSd: 4, restarts: [{ at: 20, by: 6 }, { at: 40, by: 14 }], stalls: [30] }));
    show(`重彈 #${i}`, r);
    assert.equal(r.counts.MISS, 0);
    assert.ok(r.counts.WRONG <= 3, `多判了 ${r.counts.WRONG} 個錯音`);
    assert.equal(r.restarts, 2);
    assert.ok(r.stalls >= 1 && r.stalls <= 2, `停頓 ${r.stalls}`);
    assert.ok(r.axes.flow < 80 && r.axes.pitch > 90);
    assert.ok(r.total > 90);
  });
});

/** 常彈錯、會重試或退回幾拍的練習者；每個音都帶著真正的位置 ev */
function learner(piece, seed, { stumble, back }) {
  const r = (() => { let a = seed; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; }; })();
  const out = [];
  let t = 0;
  let tries = 0;
  for (let i = 0; i < piece.events.length;) {
    const bad = tries < 4 && r() < stumble;
    for (const n of piece.events[i].notes) out.push({ midi: n.midi + (bad && r() < 0.6 ? [-2, -1, 1, 2][Math.floor(r() * 4)] : 0), vel: 70, t: t + r() * 0.05, ev: i });
    t += 0.5 + r() * 0.1 + (bad ? 0.6 + r() : 0);
    const next = bad ? r() : 1;
    tries = bad ? tries + 1 : 0;
    if (next < 0.45) continue;
    if (next < 0.45 + back) i = Math.max(0, i - 1 - Math.floor(r() * 6));
    else { i++; tries = 0; }
  }
  return out.sort((a, b) => a.t - b.t);
}

test('自由彈：試彈與重複音型不會讓位置亂跳', () => {
  // 主題＋旋律相同的變奏：伴奏從和弦改成分解和弦，彈錯時最容易被誤認成另一段
  const tune = ['GABG', 'CBAA', 'FGAF', 'EEGG', 'AGFE', 'DEFF', 'EFDD', 'CCCC'];
  const chords = ['CEG', 'FAC', 'DFA', 'CEG', 'FAC', 'DFA', 'BDG', 'CEG'];
  const left = (c, broken) => [0, 1, 2, 3].map((b) => (broken ? N(c[b % 3], 3, 1) : b ? N(c[1], 3, 1) + N(c[2], 3, 1).replace('<note>', '<note><chord/>') : N(c[0], 3, 1))).join('');
  const bars = [false, true].flatMap((broken) => tune.map((m, i) => [...m].map((s) => N(s, 4, 1)).join('') + '<backup><duration>4</duration></backup>' + left(chords[i], broken)));
  const vari = C.buildPiece(C.parseMusicXml(wrap(bars.map((b, i) => `<measure number="${i + 1}">${i ? '' : ATTR}${b}</measure>`).join(''))));
  let far = 0;
  let runs = 0;
  for (const piece of [vari, ...songs.map((_, i) => C.buildPiece(load(i)))]) for (let seed = 1; seed <= 15; seed++) {
    const f = new C.Follower(piece);
    let pos = -1;
    for (const p of learner(piece, seed, { stumble: 0.2, back: 0.3 })) {
      const r = f.noteOn(p.midi, p.t, p.vel);
      if (Math.abs(r.ev - pos) > 8 && Math.abs(r.ev - p.ev) > 8) far++;
      pos = r.ev;
    }
    runs++;
  }
  console.log(`${runs} 次彈奏，誤跳超過 8 個 event 共 ${far} 次`);
  assert.ok(far <= 6, `誤跳 ${far} 次`);
});

test('自由彈：真的退回或跳段，幾個音內就跟上，並補認前面的音', () => {
  const piece = C.buildPiece(load(2));
  const at = (i) => piece.events[i].notes.map((n) => n.midi);
  for (const [from, to] of [[30, 12], [30, 24], [12, 30]]) {
    const f = new C.Follower(piece);
    let t = 0;
    let late = 0;
    const play = (i) => { for (const m of at(i)) late += f.noteOn(m, t, 70).late.length; t += 0.5; };
    for (let i = 0; i <= from; i++) play(i);
    assert.equal(late, 0);
    let i = to;
    for (play(i); f.pos !== i && i < to + 9; play(++i));
    assert.equal(f.pos, i, `${from}→${to} 跟不上`);
    assert.ok(late >= 2, `${from}→${to} 只補認 ${late} 個音`);
  }
});

test('自由彈＋節拍器：重彈接在拍點上，參考用的節奏和流暢不扣', () => {
  songs.forEach((_, k) => {
    const piece = C.buildPiece(load(k));
    const step = piece.events.length && (piece.bars[0].tEnd - piece.bars[0].t) / (piece.bars[0].len / C.beatUnit(piece.bars[0].num, piece.bars[0].den));
    const beats = Array.from({ length: 400 }, (_, i) => i * step);
    // 每 12 個 event 就彈錯一次，隔幾拍後從那個小節的頭重彈；late＝重彈時偏離拍點多少拍
    const play = (late, lag = 0) => {
      const f = new C.Follower(piece);
      let shift = lag;
      let next = 12;
      for (let i = 0; i < piece.events.length; i++) {
        const ev = piece.events[i];
        for (const n of ev.notes) f.noteOn(n.midi, ev.t + shift, 70);
        if (i !== next) continue;
        next += 12;
        const to = piece.events.findIndex((e) => e.m === ev.m);
        const beatsGone = Math.ceil((ev.t - piece.events[to].t) / step + 0.01) + 1;
        shift += (beatsGone + late) * step;
        i = to - 1;
      }
      return C.analyze(piece, { ...f.result(), beats });
    };
    const on = play(0);
    const off = play(0.4);
    show(`重彈在拍點 #${k}`, on);
    show(`重彈不在拍點 #${k}`, off);
    assert.equal(on.stalls + on.restarts, 0);
    assert.ok(on.axes.rhythm >= 95 && on.axes.flow >= 98, `節奏 ${on.axes.rhythm} 流暢 ${on.axes.flow}`);
    assert.ok(off.axes.rhythm < on.axes.rhythm - 20 && off.axes.flow < on.axes.flow - 10);
    // 藍牙的固定延遲不算在節奏頭上
    const lag = play(0, 0.07);
    assert.equal(lag.bias, 70);
    assert.ok(lag.axes.rhythm >= 95);
  });
});

test('拍點：弱起、複拍子與後半拍的位置', () => {
  const bar = (o) => ({ idx: 1, beat: 0, num: 4, den: 4, len: 4, nominal: 4, ...o });
  assert.equal(C.beatPhase(bar(), 2), 0);
  assert.equal(C.beatPhase(bar(), 2.5), 0.5);
  assert.equal(C.beatPhase(bar({ idx: 0, len: 0.5 }), 0), 0.5);
  assert.ok(Math.abs(C.beatPhase(bar({ num: 6, den: 8, len: 3, nominal: 3 }), 0.5) - 1 / 3) < 1e-9);
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
  const beats = [0, 0.5, 1, 1.5];
  near(C.offBeat(beats, 0, 1.04).e, 0.04);
  near(C.offBeat(beats, 0, 0.96).e, -0.04);
  near(C.offBeat(beats, 0.5, 0.78).e, 0.03);
  near(C.offBeat(beats, 0, 2.02).e, 0.02);
});

test('自由彈：點譜換位置，不算退回也不算漏音', () => {
  const piece = C.buildPiece(load(1));
  const run = (...spans) => {
    const f = new C.Follower(piece);
    let t = 0;
    for (const [from, to] of spans) {
      f.seek(from);
      for (let i = from; i <= to; i++) {
        for (const n of piece.events[i].notes) {
          const r = f.noteOn(n.midi, t, 70);
          assert.equal(r.ev, i);
          assert.equal(r.type, 'hit');
          assert.equal(r.jumpedBack, false);
        }
        t += piece.events[i + 1] ? piece.events[i + 1].t - piece.events[i].t : 1;
      }
      t += 3; // 換位置花的時間
    }
    return C.analyze(piece, f.result());
  };
  const last = piece.events.length - 1;
  for (const spans of [[[20, last]], [[0, 12], [40, last]], [[30, 45], [5, 15]], [[0, 20], [8, last]]]) {
    const r = run(...spans);
    assert.equal(r.counts.MISS + r.counts.WRONG, 0);
    assert.equal(r.stalls + r.restarts + r.gaps, 0, JSON.stringify(spans));
    assert.equal(r.grade, 'SSS');
    assert.equal(r.complete, spans.length === 2 && spans[0][1] >= spans[1][0] && spans[0][0] === 0);
  }
  // 跳過去第一個音就彈錯，位置也要留在指定的地方
  const f = new C.Follower(piece);
  f.seek(40);
  assert.equal(f.noteOn(37, 0, 70).ev, 40);
});

test('自由彈只看音對不對：早晚、停頓、重彈都不扣，彈錯才扣', () => {
  const piece = C.buildPiece(load(1));
  const messy = C.simulate(piece, { jitter: 0.09, spread: 0.06, wobble: 0.3, velSd: 18, stalls: [12, 30], restarts: [{ at: 20, by: 4 }] });
  const r = free(piece, messy);
  show('音全對但很亂', r);
  assert.ok(r.total >= 98, `總分 ${r.total}`);
  assert.equal(r.counts.OK, r.hits);
  assert.equal(r.counts.PERFECT + r.counts.GREAT + r.counts.GOOD + r.counts.BAD, 0);
  assert.ok(r.bars.every((b) => b.drift === 0 && b.stall === 0));
  const wrong = free(piece, C.simulate(piece, { wrong: 0.15 }));
  assert.ok(wrong.total < 90 && Math.abs(wrong.total - wrong.axes.pitch) <= 1);
});

test('錯音會標在正確的小節', () => {
  const piece = C.buildPiece(load(2));
  const perf = C.simulate(piece, { velSd: 3 });
  const target = piece.events.find((e) => e.m === 6);
  for (const p of perf) if (Math.abs(p.t - target.t) < 0.01) p.midi += 1;
  for (const run of [timed, free]) {
    const r = run(piece, perf);
    const bad = r.bars.filter((b) => b.miss || b.wrong).map((b) => b.label);
    assert.deepEqual(bad, ['7']);
    assert.equal(r.weak.labelFrom, '7');
  }
});

test('忽快忽慢扣穩定，不扣音準', () => {
  const piece = C.buildPiece(load(1));
  const a = free(piece, C.simulate(piece, { velSd: 3 }));
  const b = free(piece, C.simulate(piece, { velSd: 3, wobble: 0.35 }));
  show('忽快忽慢', b);
  assert.equal(b.axes.pitch, 100);
  assert.ok(b.axes.steady < a.axes.steady - 25);
});

test('兩手沒對齊扣齊奏；固定延遲不扣節奏', () => {
  const piece = C.buildPiece(load(0));
  const late = C.simulate(piece, { velSd: 3 }).map((p) => ({ ...p, t: p.t + (p.midi < 60 ? 0.09 : 0) })).sort((a, b) => a.t - b.t);
  for (const run of [timed, free]) {
    const r = run(piece, late);
    show('左手慢 90ms', r);
    assert.equal(r.axes.pitch, 100);
    assert.ok(r.axes.sync < 60);
  }
  const lag = timed(piece, C.simulate(piece, { velSd: 3, latency: 0.07 }));
  assert.equal(lag.bias, 70);
  assert.equal(lag.axes.rhythm, 100);
});

test('只練一隻手時，順便彈另一手不算錯', () => {
  const score = load(1);
  const both = C.buildPiece(score);
  const right = C.buildPiece(score, { hands: 'R' });
  for (const run of [timed, free]) {
    const r = run(right, C.simulate(both, { velSd: 3 }));
    show('單手彈兩手', r);
    assert.ok(r.counts.WRONG <= 2);
    assert.equal(r.counts.MISS, 0);
  }
});

test('中途停下只評有彈到的部分', () => {
  const piece = C.buildPiece(load(1));
  const perf = C.simulate(piece, { velSd: 3 }).filter((p) => p.t < piece.bars[8].t - 0.1);
  const f = free(piece, perf);
  assert.equal(f.complete, false);
  assert.equal(f.reachedBar, '8');
  assert.equal(f.counts.MISS, 0);
  const j = new C.TimedJudge(piece);
  for (const p of perf) { j.tick(p.t); j.noteOn(p.midi, p.t, p.vel); }
  const r = C.analyze(piece, j.result());
  assert.equal(r.complete, false);
  assert.equal(r.counts.MISS, 0);
});

test('長曲子的即時跟譜夠快', () => {
  const s = load(2);
  const big = { ...s, notes: [], measures: [] };
  const len = 48;
  for (let k = 0; k < 20; k++) {
    for (const m of s.measures) big.measures.push({ ...m, beat: m.beat + k * len });
    for (const n of s.notes) big.notes.push({ ...n, id: big.notes.length, beat: n.beat + k * len, m: n.m + k * 16 });
  }
  const piece = C.buildPiece(big);
  const perf = C.simulate(piece, { jitter: 0.01 });
  const f = new C.Follower(piece);
  const t0 = performance.now();
  for (const p of perf) f.noteOn(p.midi, p.t, p.vel);
  const per = (performance.now() - t0) / perf.length;
  console.log(`${piece.events.length} 個 event，每音 ${per.toFixed(3)} ms`);
  assert.ok(per < 4);
});
