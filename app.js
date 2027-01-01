/* 琴鍵闖關 — 畫面流程：選曲 → 演奏 → 成績 */
(function () {
  'use strict';

  const C = globalThis.PianoCore;
  const { Midi, Sound, emit, listen } = globalThis.PianoInput;
  const { Stage, Sheet, ABC, DO, MARK } = globalThis.PianoStage;
  const $ = (id) => document.getElementById(id);
  const el = (tag, props = {}, ...children) => {
    const n = Object.assign(document.createElement(tag), props);
    n.append(...children.filter((c) => c !== null && c !== undefined));
    return n;
  };
  const SVG = 'http://www.w3.org/2000/svg';
  const svg = (tag, attrs = {}, text) => {
    const n = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (text !== undefined) n.textContent = text;
    return n;
  };

  // ───────── 儲存 ─────────
  const store = {
    get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 無痕模式存不了，這次照樣能用 */ } },
  };
  const saved = store.get('pq.prefs', {});
  const prefs = {
    mode: 'timed', hands: 'both', view: 'sheet', tempo: {}, metronome: true, volume: 60, tone: 'beep', accent: true, accompany: false, repeats: true,
    freeMetro: false, readMetro: false, piano: true,
    offset: 0, labels: 'do', zoom: 130, song: null, ...saved,
  };
  // 第 2 版起預設五線譜；舊設定只切換這一次，之後照使用者選的
  if (!(saved.v >= 2)) Object.assign(prefs, { v: 2, view: 'sheet' });
  const savePrefs = () => store.set('pq.prefs', prefs);
  const records = store.get('pq.records', {});

  const db = {
    open: () => new Promise((ok, no) => {
      const r = indexedDB.open('piano-quest', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('songs', { keyPath: 'id' });
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    }),
    async run(mode, fn) {
      const d = await this.open();
      return new Promise((ok, no) => {
        const q = fn(d.transaction('songs', mode).objectStore('songs'));
        q.onsuccess = () => ok(q.result);
        q.onerror = () => no(q.error);
      });
    },
    all() { return this.run('readonly', (s) => s.getAll()); },
    put(v) { return this.run('readwrite', (s) => s.put(v)); },
    del(id) { return this.run('readwrite', (s) => s.delete(id)); },
  };

  let toastTimer;
  function toast(msg, ms = 4200) {
    $('toast').textContent = msg;
    $('toast').classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $('toast').classList.remove('show'), ms);
  }
  const show = (screen) => { document.body.dataset.screen = screen; };
  const screen = () => document.body.dataset.screen;

  // ───────── 曲庫 ─────────
  let songs = [];
  let current = null;
  const section = { from: 0, to: 0 };

  function parseSong(s) {
    const score = s.midi ? C.parseMidi(s.midi) : C.parseMusicXml(s.xml, { expandRepeats: prefs.repeats });
    return { ...s, score, title: score.title || s.name || '未命名' };
  }
  async function loadLibrary() {
    songs = globalThis.PianoSongs.map((s) => parseSong({ ...s, builtin: true }));
    try {
      for (const s of (await db.all()).sort((a, b) => a.added - b.added)) {
        try { songs.push(parseSong(s)); } catch (e) { console.error('讀不回曲目', s.name, e); }
      }
    } catch (e) { console.error('曲庫打不開', e); }
    select(songs.find((s) => s.id === prefs.song) || songs[0]);
  }
  async function importFiles(files) {
    for (const f of files) {
      try {
        const buf = await f.arrayBuffer();
        const { score, xml } = await C.loadScore(buf, { expandRepeats: prefs.repeats });
        const s = { id: `s-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, name: f.name.replace(/\.[^.]+$/, ''), added: Date.now() };
        if (xml) s.xml = xml; else s.midi = buf;
        const song = { ...s, score, title: score.title || s.name };
        songs.push(song);
        select(song);
        toast(`已匯入「${song.title}」`);
        db.put(s).catch(() => toast('這次可以彈，但瀏覽器不讓存檔，下次要重新匯入。'));
      } catch (e) {
        console.error(e);
        toast(`「${f.name}」匯入失敗：${e.message}`, 7000);
      }
    }
  }

  const history = (s) => records[s.id] || [];
  const ranked = (s) => history(s).filter((r) => r.whole && r.hands === 'both');
  const best = (s) => ranked(s).reduce((a, b) => (!a || b.total > a.total ? b : a), null);

  function drawSongs() {
    $('songList').replaceChildren(...songs.map((s) => {
      const top = best(s);
      const bars = s.score.measures.length;
      const b = el('button', { className: 'song', type: 'button', onclick: () => select(s) },
        el('b', { textContent: s.title }),
        el('small', { textContent: [s.score.composer, `${bars} 小節`].filter(Boolean).join('・') }),
        top ? el('span', { className: 'best', textContent: top.grade, title: `最佳 ${top.total} 分` }) : null);
      b.setAttribute('aria-pressed', s === current);
      return el('li', {}, b);
    }));
  }

  function select(song) {
    current = song;
    prefs.song = song.id;
    savePrefs();
    section.from = 0;
    section.to = song.score.measures.length - 1;
    drawSongs();
    drawSetup();
  }

  function drawSetup() {
    const { score } = current;
    $('songTitle').textContent = current.title;
    const notes = score.notes.length;
    const m = score.measures[0];
    $('songMeta').textContent = [score.composer, `${score.measures.length} 小節`, `${notes} 個音`, `${m.num}/${m.den} 拍`].filter(Boolean).join('・');
    $('removeSong').hidden = !!current.builtin;
    $('removeSong').textContent = '移除這首';
    for (const name of ['mode', 'hands', 'view']) {
      for (const r of document.querySelectorAll(`input[name="${name}"]`)) r.checked = r.value === prefs[name];
    }
    const options = () => score.measures.map((x, i) => el('option', { value: i, textContent: x.label }));
    $('from').replaceChildren(...options());
    $('to').replaceChildren(...options());
    for (const k of ['accompany', 'repeats']) $(k).checked = prefs[k];
    refreshSetup();
    drawHistory();
  }

  // ── 速度：存的是相對原譜的倍率，畫面上一律用 BPM。中途變速的曲子會等比例跟著變
  const UNIT = { 2: '二分音符', 1.5: '附點四分音符', 0.75: '附點八分音符', 0.5: '八分音符' };
  const BPM_MIN = 20;
  const BPM_MAX = 300;
  function scoreBpm(index = section.from) {
    const { score } = current;
    const m = score.measures[index];
    const at = score.tempos.findLast((t) => t.beat <= m.beat + 0.01) || score.tempos[0];
    const unit = C.beatUnit(m.num, m.den);
    return { bpm: at.bpm / unit, unit };
  }
  const ratio = () => prefs.tempo[current.id] || 1;
  function setBpm(value) {
    const { bpm } = scoreBpm();
    if (Number.isFinite(value) && value > 0) {
      const v = Math.min(BPM_MAX, Math.max(BPM_MIN, Math.round(value)));
      prefs.tempo[current.id] = v === Math.round(bpm) ? 1 : v / bpm;
      savePrefs();
    }
    refreshSetup();
  }

  // 節拍器在每種玩法各自記開關：自由彈和看譜預設不開
  const METRO = { timed: 'metronome', free: 'freeMetro', read: 'readMetro' };

  function refreshSetup() {
    const { score } = current;
    const { mode } = prefs;
    const timed = mode === 'timed';
    const metro = prefs[METRO[mode]];
    $('metronome').checked = metro;
    $('handsField').hidden = $('viewField').hidden = mode === 'read';
    $('from').value = section.from;
    $('to').value = section.to;
    const parts = C.sectionsOf(score);
    const last = score.measures.length - 1;
    $('partsField').hidden = !parts.length;
    $('parts').replaceChildren(...(parts.length ? [{ name: '整首', from: 0, to: last }, ...parts] : []).map((p) => {
      const b = el('button', { type: 'button', textContent: p.name, onclick: () => { Object.assign(section, { from: p.from, to: p.to }); refreshSetup(); } });
      b.setAttribute('aria-pressed', p.from === section.from && p.to === section.to);
      return b;
    }));
    $('wholeSong').hidden = section.from === 0 && section.to === score.measures.length - 1;
    $('bpmField').hidden = !timed && !metro;
    $('accentField').hidden = mode === 'free' || (mode === 'read' && !metro); // 自由彈不知道會重彈幾次，每一拍都一樣
    $('accompField').hidden = !timed || prefs.hands === 'both';
    $('repeatField').hidden = !score.hasRepeat;
    const { bpm, unit } = scoreBpm();
    $('bpm').value = Math.round(bpm * ratio());
    $('bpmNote').textContent = `原譜 ${Math.round(bpm)}${unit === 1 ? '' : `，以${UNIT[unit] || '譜上的一拍'}為一拍`}`;
    $('bpmReset').hidden = Math.round(bpm * ratio()) === Math.round(bpm);
    const notes = [];
    if (score.tempoGuessed && (timed || metro)) notes.push('這份譜沒有標速度，先當成 BPM 96，可以自己改。');
    if (current.midi && mode === 'read') notes.push('MIDI 檔裡沒有五線譜，不能用看譜模式。');
    else if (current.midi && prefs.view === 'sheet') notes.push('MIDI 檔裡沒有五線譜，會改用落下音符。');
    $('startBtn').disabled = mode === 'read' && !current.xml;
    $('setupNote').textContent = notes.join('');
  }

  function drawHistory() {
    const box = $('history');
    const rows = ranked(current).slice(-20);
    box.replaceChildren();
    if (rows.length < 2) return;
    const W = 460;
    const H = 110;
    const x = (i) => 34 + (i * (W - 80)) / (rows.length - 1);
    const y = (v) => H - 10 - (v / 100) * (H - 24);
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `最近 ${rows.length} 次總分，從 ${rows[0].total} 到 ${rows.at(-1).total}` });
    for (const v of [50, 100]) {
      s.append(svg('line', { x1: 34, x2: W - 40, y1: y(v), y2: y(v), stroke: '#1f2c3a' }));
      s.append(svg('text', { x: 28, y: y(v) + 4, 'text-anchor': 'end', 'font-size': 12, fill: '#8a98a8' }, v));
    }
    const line = rows.map((r, i) => `${x(i)},${y(r.total)}`).join(' ');
    s.append(svg('polygon', { points: `${x(0)},${y(0)} ${line} ${x(rows.length - 1)},${y(0)}`, fill: '#38d0ff', 'fill-opacity': 0.1 }));
    s.append(svg('polyline', { points: line, fill: 'none', stroke: '#38d0ff', 'stroke-opacity': 0.25, 'stroke-width': 7, 'stroke-linejoin': 'round' }));
    s.append(svg('polyline', { points: line, fill: 'none', stroke: '#38d0ff', 'stroke-width': 2, 'stroke-linejoin': 'round' }));
    rows.forEach((r, i) => {
      const g = svg('g');
      g.append(svg('title', {}, `${new Date(r.at).toLocaleString('zh-TW', { dateStyle: 'short', timeStyle: 'short' })}　${r.grade} ${r.total} 分${r.mode === 'timed' ? (r.bpm ? `・BPM ${r.bpm}` : `・速度 ${r.speed}%`) : `・自由彈${r.bpm ? `，節拍器 ${r.bpm}` : ''}`}`));
      g.append(svg('circle', { cx: x(i), cy: y(r.total), r: 13, fill: 'transparent' }));
      g.append(svg('circle', { cx: x(i), cy: y(r.total), r: 4.5, fill: '#38d0ff', stroke: '#101822', 'stroke-width': 2 }));
      s.append(g);
    });
    s.append(svg('text', { x: W - 32, y: y(rows.at(-1).total) + 5, 'font-size': 16, 'font-weight': 800, fill: '#e6edf3' }, Math.round(rows.at(-1).total)));
    box.append(el('h3', { textContent: `最近 ${rows.length} 次總分` }), s);
  }

  // ───────── 演奏 ─────────
  const stage = new Stage($('stage'));
  const sheet = new Sheet($('sheet'));
  let game = null;
  let reader = null; // 看譜模式
  let lastReport = null;
  let wakeLock = null;

  stage.onkey = (type, midi, time) => emit({ type, midi, vel: 72, time, source: 'touch' });

  async function start({ demo = false, tempo = ratio() } = {}) {
    Sound.unlock();
    const { score } = current;
    const mode = demo ? 'timed' : prefs.mode;
    if (mode === 'read') { startRead(); return; }
    const metro = mode === 'free' && prefs.freeMetro;
    const speed = mode === 'timed' || metro ? tempo : 1;
    const { bpm: written, unit } = scoreBpm();
    let piece;
    try {
      piece = C.buildPiece(score, { hands: prefs.hands, from: section.from, to: section.to, speed });
    } catch (e) { toast(e.message); return; }
    if (game) stop();
    $('toast').classList.remove('show');
    $('sheet').style.clipPath = '';
    const lanes = !(prefs.view === 'sheet' && current.xml);
    show('play');
    $('play').classList.remove('read');
    $('play').classList.toggle('sheet', !lanes);
    $('play').classList.toggle('nokeys', !lanes && !prefs.piano);
    $('play').classList.toggle('pick', !lanes && mode === 'free');
    $('pauseBox').hidden = true;
    $('hudTitle').textContent = current.title;
    $('finishBtn').hidden = mode === 'timed' || metro;
    $('cue').replaceChildren();
    stage.setPiece(piece, { labels: prefs.labels, lanes, piano: prefs.piano });
    if (!lanes) {
      try { await sheet.load(current.xml, prefs.zoom / 100); fitSheet(); }
      catch (e) { console.error(e); toast('這份譜畫不出五線譜，改用落下音符。'); $('play').classList.remove('sheet', 'nokeys', 'pick'); stage.setPiece(piece, { labels: prefs.labels }); }
      $('sheetBox').scrollTop = 0;
    }
    const b = piece.bars[0];
    const beatSec = (b.tEnd - b.t) / ((b.len * b.den) / 4);
    const clicks = [];
    if (demo) for (let i = b.num; i > 0; i--) clicks.push({ t: -i * beatSec, level: clickLevel(b, ((b.num - i) * 4) / b.den), count: i });
    if (prefs.metronome) for (const bar of piece.bars) {
      // 弱起小節的第一下不是重拍
      const skip = bar === b && bar.idx === 0 ? Math.max(0, bar.nominal - bar.len) : 0;
      const n = Math.round((bar.len * bar.den) / 4);
      for (let i = 0; i < n; i++) clicks.push({ t: bar.t + ((bar.tEnd - bar.t) * i) / n, level: clickLevel(bar, skip + (i * 4) / bar.den) });
    }
    // 自由彈跟節拍器：只打正拍，不打拍子中間的細分
    const pulse = C.beatUnit(b.num, b.den);
    const waiting = mode === 'timed' ? { bar: b, step: beatSec } : { bar: { num: Math.max(1, Math.round(b.nominal / pulse)), den: 4 }, step: pulseAt(b) };
    game = {
      piece, mode, demo, metro, startEv: 0, beats: [], seeks: [], speed, tempo, unit, bpm: Math.round(written * speed), score, song: current, sheetOn: !lanes && $('play').classList.contains('sheet'),
      t0: performance.now() + b.num * beatSec * 1000 + 700,
      waiting: (mode === 'timed' && !demo) || metro ? { ...waiting, grid: performance.now() + 500, n: 0, queue: [] } : null,
      judge: mode === 'timed' ? new C.TimedJudge(piece) : new C.Follower(piece),
      clicks, click: 0, bot: demo ? C.simulate(piece, { velSd: 3 }) : [], botAt: 0, botOff: [],
      ghostAt: 0, head: 0, started: false, lastNote: 0, trail: [], combo: 0, hits: 0, bad: 0,
      log: [], pedal: [], paused: false, grace: -1e9, whole: section.from === 0 && section.to === score.measures.length - 1,
      hands: prefs.hands, from: section.from, to: section.to,
    };
    if (game.waiting) drawWaiting(game);
    else if (mode === 'free') $('cue').replaceChildren(el('span', { textContent: game.sheetOn ? '彈下第一個音就開始，點譜可以換位置' : '彈下第一個音就開始' }));
    navigator.wakeLock?.request('screen').then((l) => { wakeLock = l; }, () => {});
    requestAnimationFrame(frame);
  }

  /** 節拍器一下；選「答答答答」時第一拍跟其他拍一樣 */
  const tick = (perfTime, level) => Sound.click(perfTime, prefs.accent ? level : Math.min(level, 1));

  /** 這個小節的一拍（複拍子是附點音符）有幾秒 */
  const pulseAt = (bar) => ((bar.tEnd - bar.t) / bar.len) * C.beatUnit(bar.num, bar.den);
  const barOf = (g, ev) => g.piece.bars.find((x) => x.idx === ev.m) || g.piece.bars[0];

  function clickLevel(bar, at) {
    if (at < 0.01) return 2;
    const beats = at / C.beatUnit(bar.num, bar.den);
    return Math.abs(beats - Math.round(beats)) < 0.01 ? 1 : 0;
  }

  // ── 等第一個音：譜停著，只有節拍器一直打
  function drawWaiting(g) {
    const { bar } = g.waiting;
    const beats = Math.max(1, Math.round((bar.num * 4) / bar.den / C.beatUnit(bar.num, bar.den)));
    g.waiting.dots = Array.from({ length: beats }, () => el('i'));
    $('cue').replaceChildren(el('span', { className: 'wait' }, el('div', { className: prefs.accent && g.mode === 'timed' ? 'beats accent' : 'beats' }, ...g.waiting.dots), g.metro && g.sheetOn ? '彈下第一個音就開始，點譜可以換位置' : '彈下第一個音就開始'));
  }
  function tickWaiting(g, now) {
    const w = g.waiting;
    const step = w.step * 1000;
    while (w.grid + w.n * step < now + 120) {
      const at = w.grid + w.n * step;
      const level = clickLevel(w.bar, ((w.n % w.bar.num) * 4) / w.bar.den);
      if ((g.metro || prefs.metronome) && at > now - 50) w.queue.push({ at, node: tick(at, g.metro ? 1 : level) });
      w.n++;
    }
    w.queue = w.queue.filter((q) => q.at > now - 200);
    const inBar = (((now - w.grid) / step) % w.bar.num) / w.bar.num;
    const lit = now < w.grid ? -1 : Math.floor(inBar * w.dots.length);
    if (lit !== w.lit) { w.lit = lit; w.dots.forEach((d, i) => d.classList.toggle('on', i === lit)); }
  }
  function begin(g, time) {
    const w = g.waiting;
    // 跟節拍器的自由彈：時間 0 就是某一下拍點，跟譜上的位置無關
    const first = g.piece.events[g.startEv];
    const at = g.metro ? C.beatPhase(barOf(g, first), first.beat) * w.step : first.t;
    const { start: zero, snapped } = C.alignStart({ press: (time - prefs.offset) / 1000, grid: w.grid / 1000, step: w.step, at });
    g.t0 = zero * 1000;
    let after = time + 30; // 這之前的拍點已經響過，不重複打
    for (const q of w.queue) {
      if (snapped) after = Math.max(after, q.at + 30);
      else if (q.at > performance.now()) q.node?.disconnect();
    }
    if (g.metro) for (g.beats = [0]; g.t0 + (g.beats.at(-1) + w.step) * 1000 <= after;) g.beats.push(g.beats.at(-1) + w.step);
    const next = g.clicks.findIndex((c) => g.t0 + c.t * 1000 > after);
    g.click = next < 0 ? g.clicks.length : next;
    g.ghostAt = Math.max(0, g.piece.ghost.findIndex((n) => n.t > at - 0.05));
    g.waiting = null;
    g.started = true;
    $('cue').replaceChildren();
    $('finishBtn').hidden = false;
  }

  /** 自由彈的節拍器：從上一下往後排，速度跟著現在彈到的小節 */
  function pulseClicks(g, t) {
    const step = pulseAt(barOf(g, g.piece.events[Math.max(0, g.judge.pos)]));
    while (g.beats.at(-1) + step < t + 0.15) {
      const b = g.beats.at(-1) + step;
      g.beats.push(b);
      if (b > t - 0.05) tick(g.t0 + b * 1000, 1);
    }
  }

  function stop() {
    game = null;
    reader = null;
    $('pauseBox').hidden = true;
    Sound.silence();
    wakeLock?.release().catch(() => {});
    wakeLock = null;
  }

  const songTime = (g, now) => (now - g.t0) / 1000;

  function frame(now) {
    const g = game;
    if (!g) return;
    requestAnimationFrame(frame);
    if (g.paused) return;
    if ((g.metro || (g.mode === 'timed' && prefs.metronome)) && prefs.volume && !g.muted && !Sound.alive(now)) {
      g.muted = true;
      toast('節拍器的聲音被系統中斷了，點一下畫面恢復。', 6000);
    }
    const dt = Math.min(0.05, (now - (g.prev || now)) / 1000);
    g.prev = now;
    let expected = null;
    if (g.waiting) {
      tickWaiting(g, now);
      expected = g.piece.events[g.startEv];
      g.head = expected.t;
      if (g.sheetOn) moveCursor(g, expected);
    } else if (g.mode === 'timed') {
      const t = songTime(g, now);
      g.head = t;
      while (g.click < g.clicks.length && g.clicks[g.click].t < t + 0.15) {
        const c = g.clicks[g.click++];
        if (c.t > t - 0.05) tick(g.t0 + c.t * 1000, c.level);
      }
      const count = g.clicks.findLast((c) => c.count && c.t <= t);
      if (t < 0) $('cue').replaceChildren(...(count ? [el('span', { className: 'count', textContent: count.count })] : []));
      else if (!g.started) { g.started = true; $('cue').replaceChildren(); }
      if (g.demo) playBot(g, t);
      if (prefs.accompany && g.hands !== 'both' && !g.demo) playGhost(g, t);
      const missed = g.judge.tick(t - prefs.offset / 1000);
      if (missed.length) {
        for (const n of missed) { stage.miss(n); if (g.sheetOn) sheet.mark(n, 'miss'); }
        g.bad += missed.length;
        breakCombo(g);
        stage.say('MISS');
      }
      if (t > g.piece.noteEnd + 0.9) { finish(); return; }
      if (g.sheetOn) moveCursor(g, g.piece.events[Math.max(0, g.piece.events.findLastIndex((e) => e.t <= t + 0.03))]);
    } else {
      if (g.metro) pulseClicks(g, songTime(g, now));
      expected = nextEvent(g);
      const base = g.judge.pos >= 0 ? g.piece.events[g.judge.pos].t : 0;
      const goal = expected ? expected.t : g.piece.noteEnd;
      if (g.head < base || g.head > goal) g.head += ((g.head < base ? base : goal) - g.head) * Math.min(1, dt * 14);
      else if (g.started) g.head = Math.min(goal, g.head + dt / (g.pace || 1));
      if (g.sheetOn && expected) moveCursor(g, expected);
      const idle = now - g.lastNote;
      if (g.started && ((g.judge.finished && idle > 1600) || (g.judge.pos === g.piece.events.length - 1 && idle > 3500))) { finish(); return; }
    }
    stage.draw(g.head, now, expected);
    const total = Math.max(0.1, g.piece.noteEnd);
    $('progress').style.transform = `scaleX(${Math.min(1, Math.max(0, g.head / total))})`;
    const bar = g.piece.bars.findLast((x) => x.t <= g.head + 0.02) || g.piece.bars[0];
    const label = `第 ${bar.label} 小節`;
    if ($('hudBar').textContent !== label) $('hudBar').textContent = label;
    const acc = String(g.hits + g.bad ? Math.round((100 * g.hits) / (g.hits + g.bad)) : 100);
    if ($('hudAcc').textContent !== acc) $('hudAcc').textContent = acc;
  }

  function nextEvent(g) {
    const evs = g.piece.events;
    const s = g.judge.pos;
    if (g.judge.jump >= 0) return evs[g.judge.jump];
    if (s < 0) return evs[0];
    if (evs[s].notes.some((n) => !stage.state.has(n.id)) && performance.now() - g.lastNote < 900) return evs[s];
    return evs[s + 1] || null;
  }

  const LINE_ABOVE = 50; // 五線譜上方留給速度、段落記號和指法
  const LINE_BELOW = 26;
  const MIN_ZOOM = 0.6;

  function moveCursor(g, ev) {
    if (g.cursorEv === ev) return;
    g.cursorEv = ev;
    const at = ev.notes.map((n) => sheet.where(n)).find(Boolean);
    const cur = $('sheetCursor');
    if (!at) return;
    const ox = $('sheet').offsetLeft;
    const oy = $('sheet').offsetTop;
    Object.assign(cur.style, { display: 'block', height: `${at.bottom - at.top + 30}px`, transform: `translate(${ox + at.x - 17}px, ${oy + at.top - 15}px)` });
    if (g.system !== at.top) {
      g.system = at.top;
      scrollToLine(g, at, oy);
    }
  }

  const lineTop = (oy, line) => { const y = oy + line.top - LINE_ABOVE; return y < 60 ? 0 : y; };
  const glide = (y) => $('sheetBox').scrollTo({ top: y, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });

  /** 正在彈的那行放在畫面第二行（點譜換過位置就是點的那個高度，g.row），上一行留著看得到；一次只捲一行。退回去時，那行還看得到就不捲。 */
  function scrollToLine(g, at, oy) {
    const box = $('sheetBox');
    const tops = sheet.lines.map((l) => l.top);
    const i = tops.indexOf(at.top);
    g.firstLine = Math.min(g.firstLine ?? i, i);
    const row = g.row ?? 1;
    const line = Math.max(g.firstLine, i - row);
    const goal = (k) => lineTop(oy, sheet.lines[k]);
    if (i >= g.scrollLine && i < g.scrollLine + row) return;
    g.scrollLine = line;
    // 譜太大、兩行放不下時，至少讓正在彈的那行完整
    let y = Math.max(goal(line), Math.min(goal(i), oy + at.bottom + LINE_BELOW - box.clientHeight));
    if (g.hold && line > g.firstLine) y = Math.min(y, Math.max(0, goal(i) - g.hold));
    glide(y);
  }

  /** 點譜換位置：那行看得到就不捲，被切到才捲到剛好完整；之後往下彈也維持在這個高度 */
  function holdLine(g, line) {
    const box = $('sheetBox');
    const { lines } = sheet;
    const oy = $('sheet').offsetTop;
    const i = lines.indexOf(line);
    const now = box.scrollTop;
    const low = oy + line.bottom + LINE_BELOW - box.clientHeight;
    const y = now > oy + line.top - 15 ? lineTop(oy, line) : Math.max(now, Math.min(low, lineTop(oy, line)));
    if (Math.abs(y - now) > 1) glide(y);
    const top = Math.min(i, lines.findIndex((l) => oy + l.top >= y));
    Object.assign(g, { system: line.top, scrollLine: top, row: Math.max(1, i - top), hold: i > top ? lineTop(oy, line) - y : 0, firstLine: Math.min(g.firstLine ?? top, top) });
  }

  /** 縮到畫面放得下兩行；設定裡的大小當上限 */
  function fitSheet() {
    let zoom = prefs.zoom / 100;
    if (sheet.zoom !== zoom) sheet.render(zoom);
    for (let i = 0; i < 4; i++) {
      const { lines } = sheet;
      const need = Math.max(0, ...lines.slice(1).map((l, k) => l.bottom - lines[k].top)) + LINE_ABOVE + LINE_BELOW;
      const room = $('sheetBox').clientHeight;
      if (need <= room || zoom <= MIN_ZOOM) return;
      zoom = Math.max(MIN_ZOOM, Math.min(zoom - 0.03, zoom * (room / need)));
      sheet.render(zoom);
    }
  }

  function playBot(g, t) {
    while (g.botAt < g.bot.length && g.bot[g.botAt].t <= t) {
      const n = g.bot[g.botAt++];
      Sound.noteOn(n.midi, n.vel);
      emit({ type: 'on', midi: n.midi, vel: n.vel, time: g.t0 + n.t * 1000 + prefs.offset, source: 'bot' });
      g.botOff.push({ midi: n.midi, t: n.t + Math.max(0.08, n.dur * 0.92) });
    }
    releaseDue(g, t, (o) => emit({ type: 'off', midi: o.midi, time: 0, source: 'bot' }));
  }
  function playGhost(g, t) {
    const list = g.piece.ghost;
    while (g.ghostAt < list.length && list[g.ghostAt].t <= t) {
      const n = list[g.ghostAt++];
      Sound.noteOn(n.midi, 58);
      g.botOff.push({ midi: n.midi, t: n.t + Math.max(0.08, (n.end - n.t) * 0.92) });
    }
    releaseDue(g, t);
  }
  function releaseDue(g, t, also) {
    g.botOff = g.botOff.filter((o) => {
      if (o.t > t) return true;
      Sound.noteOff(o.midi);
      also?.(o);
      return false;
    });
  }

  function breakCombo(g) { g.combo = 0; stage.combo = 0; }
  function addCombo(g) { g.combo++; stage.combo = g.combo; stage.comboAt = performance.now(); }

  /** 自由彈點譜：找最近的音，從那裡開始彈 */
  function pick(e) {
    const g = game;
    if (!g?.sheetOn || g.mode !== 'free' || g.paused) return;
    const host = $('sheet').getBoundingClientRect();
    const x = e.clientX - host.left;
    const y = e.clientY - host.top;
    const gap = (l) => Math.max(l.top - y, y - l.bottom, 0);
    const line = sheet.lines.reduce((a, b) => (gap(b) < gap(a) ? b : a));
    const evs = g.piece.events;
    const now = Math.max(0, g.judge.pos);
    let hit = null;
    for (const ev of evs) {
      const at = ev.notes.map((n) => sheet.where(n)).find(Boolean);
      if (!at || at.top !== line.top) continue;
      const d = Math.abs(at.x - x);
      // 反覆記號會讓同一個位置出現兩次，選離現在近的那次
      if (!hit || d < hit.d - 1 || (d < hit.d + 1 && Math.abs(ev.i - now) < Math.abs(hit.ev.i - now))) hit = { ev, d };
    }
    if (!hit) return;
    const { ev } = hit;
    if (g.started) {
      g.judge.seek(ev.i);
      g.seeks.push([Math.round(songTime(g, performance.now()) * 1000), ev.i]);
      stage.rewind(ev.i);
      for (const x of evs.slice(ev.i)) for (const n of x.notes) sheet.mark(n, null);
      breakCombo(g);
    } else {
      g.startEv = ev.i;
      g.judge.seek(ev.i);
    }
    Object.assign(g, { trail: [], lastNote: performance.now(), head: ev.t, cursorEv: null });
    holdLine(g, line);
  }

  /** 自由彈不判早晚，只用最近幾個音推算當下速度，讓落下音符跟著走 */
  function followPace(g, ev, t) {
    const last = g.trail.at(-1);
    if (last?.ev === ev) return;
    if (last && ev.t <= last.x) g.trail = [];
    const line = g.trail.slice(-6);
    if (line.length >= 3) {
      const [a, b] = [line[0], line.at(-1)];
      g.pace = Math.min(5, Math.max(0.3, (b.y - a.y) / Math.max(0.05, b.x - a.x)));
      if (t - (b.y + (ev.t - b.x) * g.pace) > 0.9) g.trail = [];
    }
    g.trail.push({ ev, x: ev.t, y: t });
  }

  function onPlayNote(e) {
    const g = game;
    if (!g || g.paused || (g.demo && e.source !== 'bot')) return;
    if (e.type === 'off') { stage.release(e.midi); return; }
    if (g.waiting && e.type === 'on') {
      if (!g.piece.events[g.startEv].pitches.has(e.midi)) { stage.press(e.midi, 'bad'); return; }
      begin(g, e.time);
    }
    if (g.waiting) return;
    if (e.type === 'pedal') { g.pedal.push([Math.round(e.time - g.t0), e.value]); return; }
    let r;
    if (g.mode === 'timed') {
      const t = songTime(g, e.time) - prefs.offset / 1000;
      if (t < g.piece.events[0].t - 0.35 || t < g.grace) { stage.press(e.midi, 'R'); return; }
      g.log.push([Math.round(t * 1000), e.midi, e.vel]);
      r = g.judge.noteOn(e.midi, t, e.vel);
      if (r.type === 'hit') r.sub = r.judge === 'PERFECT' ? '' : r.dt > 0 ? '晚' : '早';
    } else {
      if (!g.started) {
        if (!g.piece.events[g.startEv].pitches.has(e.midi)) { stage.press(e.midi, 'bad'); return; }
        g.started = true;
        g.t0 = e.time;
        $('cue').replaceChildren();
      }
      const t = songTime(g, e.time) - (g.metro ? prefs.offset / 1000 : 0);
      g.log.push([Math.round(t * 1000), e.midi, e.vel]);
      r = g.judge.noteOn(e.midi, t, e.vel);
      const evs = g.piece.events;
      if (r.jumpedBack) {
        stage.rewind(r.from);
        g.trail = [];
        breakCombo(g);
        if (g.sheetOn) for (const ev of evs.slice(r.from)) for (const n of ev.notes) sheet.mark(n, null);
      }
      for (const { note } of r.late) {
        stage.state.set(note.id, 'hit');
        g.hits++;
        if (g.sheetOn) sheet.mark(note, 'hit');
      }
      if (!r.jumpedBack && r.type === 'hit' && r.prev >= 0) {
        const skipped = evs.slice(r.prev, r.ev).flatMap((ev) => ev.notes).filter((n) => !stage.state.has(n.id));
        if (skipped.length) {
          // 剛退回時位置可能先認錯、清掉不該清的標色；用整條路徑核對，彈過的補回來，真的沒彈才算漏
          const { hits } = g.judge.result();
          for (const ev of evs.slice(Math.max(0, r.ev - 16), r.ev)) for (const n of ev.notes) if (!stage.state.has(n.id) && hits.has(n.id)) {
            stage.state.set(n.id, 'hit');
            if (g.sheetOn) sheet.mark(n, 'hit');
          }
          for (const n of skipped) if (!hits.has(n.id)) {
            stage.miss(n);
            g.bad++;
            breakCombo(g);
            if (g.sheetOn) sheet.mark(n, 'miss');
          }
        }
      }
      if (r.type === 'hit') {
        r.judge = 'OK';
        followPace(g, evs[r.ev], t);
      }
    }
    g.lastNote = performance.now();
    if (r.type === 'hit') {
      stage.press(e.midi, r.note.hand);
      stage.hit(r.note, r.judge);
      stage.say(r.judge, r.sub);
      g.hits++;
      if (r.judge === 'BAD') breakCombo(g); else addCombo(g);
      if (g.sheetOn) sheet.mark(r.note, r.judge === 'BAD' || r.judge === 'GOOD' ? 'late' : 'hit');
    } else if (r.type === 'wrong') {
      stage.press(e.midi, 'bad');
      stage.say('WRONG');
      g.bad++;
      breakCombo(g);
    } else stage.press(e.midi, 'R');
  }

  function pause() {
    const g = game;
    if (!g || g.paused) return;
    g.paused = true;
    g.pausedAt = performance.now();
    Sound.silence();
    $('pauseBox').hidden = false;
    $('resumeBtn').focus();
  }
  function resume() {
    const g = game;
    if (!g?.paused) return;
    Sound.unlock();
    $('pauseBox').hidden = true;
    const now = performance.now();
    if (g.waiting) Object.assign(g.waiting, { grid: now + 400, n: 0, queue: [] });
    else if (g.mode === 'timed') {
      // 倒帶一小節再接回去，已經判過的音不重算
      const t = songTime(g, g.pausedAt);
      const bar = g.piece.bars[0];
      const back = Math.min(t + 1.5, bar.tEnd - bar.t);
      g.t0 = now - (t - back) * 1000;
      g.grace = t - 0.3;
      g.click = Math.max(0, g.clicks.findIndex((c) => c.t >= t - back));
      g.botOff = [];
    } else g.t0 += now - g.pausedAt;
    g.lastNote = now;
    g.prev = now;
    g.paused = false;
  }

  function finish() {
    const g = game;
    if (!g) return;
    if (g.mode === 'timed') g.judge.tick(songTime(g, performance.now()) - prefs.offset / 1000);
    const played = g.log.length;
    stop();
    if (!played) {
      show('home');
      toast('這次沒有收到任何音。先確認鋼琴有連上。', 6000);
      if (Midi.status !== 'ready') openMidi();
      return;
    }
    const report = C.analyze(g.piece, { ...g.judge.result(), beats: g.metro ? g.beats : null });
    showResult(g, report);
  }

  // ───────── 看譜：不接琴、不評分，整頁翻 ─────────
  async function startRead() {
    if (!current.xml) { toast('MIDI 檔裡沒有五線譜，不能用看譜模式。'); return; }
    if (game || reader) stop();
    $('toast').classList.remove('show');
    show('play');
    $('play').classList.remove('nokeys', 'pick');
    $('play').classList.add('sheet', 'read');
    $('hudTitle').textContent = current.title;
    try { await sheet.load(current.xml, prefs.zoom / 100); }
    catch (e) { console.error(e); toast('這份譜畫不出五線譜。'); goHome(); return; }
    reader = { pages: [], page: 0, measure: section.from, next: 0, beat: 0 };
    paginate(section.from);
    readMetro();
    navigator.wakeLock?.request('screen').then((l) => { wakeLock = l; }, () => {});
    requestAnimationFrame(readFrame);
    if (reader.pages.length > 1) toast('點畫面或往左、往上滑到下一頁，點左邊或往右、往下滑回上一頁。', 4000);
  }

  /** 照畫面高度分頁，每頁都是完整的幾行；measure＝要停在哪一小節那頁 */
  function paginate(measure) {
    const { lines, lineOf } = sheet;
    const { measures } = current.score;
    const row = (i) => lines.findIndex((l) => l.top === lineOf[measures[i].written]);
    const rows = [];
    // 合併成一格的多小節休止，後面幾小節在譜上找不到，算在前一小節那行
    for (let i = section.from; i <= section.to; i++) { const r = row(i); rows.push(r >= 0 ? r : rows.at(-1) ?? 0); }
    const room = $('sheetBox').clientHeight - LINE_ABOVE - LINE_BELOW;
    const end = Math.max(...rows);
    reader.pages = [];
    for (let a = Math.min(...rows); a <= end;) {
      let b = a;
      while (b < end && lines[b + 1].bottom - lines[a].top <= room) b++;
      reader.pages.push({ a, b, measure: section.from + Math.max(0, rows.findIndex((r) => r >= a && r <= b)) });
      a = b + 1;
    }
    const at = rows[measure - section.from];
    showPage(Math.max(0, reader.pages.findIndex((p) => at >= p.a && at <= p.b)));
  }

  function showPage(i) {
    const { pages } = reader;
    if (i < 0) return;
    if (i >= pages.length) { toast('最後一頁了。', 1500); return; }
    const { a, b, measure } = pages[i];
    const { lines } = sheet;
    Object.assign(reader, { page: i, measure });
    // 只露出這一頁的行，上下頁的譜不要露半截
    const top = lines[a].top - LINE_ABOVE;
    const cut = b < lines.length - 1 ? `${$('sheet').offsetHeight - (lines[b + 1].top - 34)}px` : '-100px';
    $('sheet').style.clipPath = `inset(${a ? `${top + 16}px` : '-100px'} 0 ${cut} 0)`;
    $('sheetBox').scrollTop = a ? $('sheet').offsetTop + top : 0;
    $('readPrev').disabled = i === 0;
    $('readNext').disabled = i === pages.length - 1;
    $('hudBar').textContent = `第 ${i + 1}／${pages.length} 頁`;
    $('progress').style.transform = `scaleX(${(i + 1) / pages.length})`;
  }

  /** 往左或往上滑到下一頁，往右或往下滑回上一頁 */
  let swipe = null;
  function readSwipe(e) {
    const from = swipe;
    swipe = null;
    if (!reader || !from) return;
    const dx = e.clientX - from.x;
    const dy = e.clientY - from.y;
    const move = Math.abs(dx) > Math.abs(dy) ? dx : dy;
    if (Math.abs(move) < 50) return;
    reader.swiped = performance.now();
    showPage(reader.page + (move < 0 ? 1 : -1));
  }
  function readTap(e) {
    if (performance.now() - (reader.swiped || -1e9) < 400) return; // 滑完放開也會送出 click，不要翻兩次
    const box = $('sheetBox').getBoundingClientRect();
    showPage(reader.page + (e.clientX - box.left < box.width * 0.3 ? -1 : 1));
  }
  /** 藍牙翻頁踏板送的是方向鍵或 PageUp、PageDown */
  function readKey(e) {
    if (e.code === 'Escape') { goHome(); return; }
    if (e.target.tagName === 'BUTTON' && (e.code === 'Space' || e.code === 'Enter')) return;
    const by = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, Space: 1, Enter: 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1 }[e.code];
    if (!by) return;
    e.preventDefault();
    showPage(reader.page + by);
  }

  /** 節拍器每次打開都從第一拍重新數 */
  function readMetro() {
    $('readMetro').setAttribute('aria-pressed', prefs.readMetro);
    Object.assign(reader, { next: performance.now() + 400, beat: 0, muted: false });
  }
  function readFrame(now) {
    const r = reader;
    if (!r) return;
    requestAnimationFrame(readFrame);
    if (!prefs.readMetro) return;
    if (prefs.volume && !r.muted && !Sound.alive(now)) {
      r.muted = true;
      toast('節拍器的聲音被系統中斷了，點一下畫面恢復。', 6000);
    }
    if (r.next < now - 200) Object.assign(r, { next: now + 100, beat: 0 }); // 切出去再回來
    while (r.next < now + 120) {
      if (!r.beat) {
        // 換頁後拍號或速度不一樣，等到下一個小節頭才換
        const m = current.score.measures[r.measure];
        const { bpm, unit } = scoreBpm(r.measure);
        Object.assign(r, { step: 60000 / (bpm * ratio()), count: Math.max(1, Math.round(m.nominal / unit)) });
      }
      tick(r.next, r.beat ? 1 : 2);
      r.next += r.step;
      r.beat = (r.beat + 1) % r.count;
    }
  }

  // ───────── 成績 ─────────
  function showResult(g, r) {
    const prev = best(g.song);
    const row = {
      at: Date.now(), total: r.total, grade: r.grade, axes: r.axes, mode: g.mode, speed: Math.round(g.speed * 100), bpm: g.mode === 'timed' || g.metro ? g.bpm : null, hands: g.hands,
      from: g.from, to: g.to, whole: g.whole && r.complete,
    };
    if (!g.demo) {
      records[g.song.id] = [...history(g.song), row].slice(-100);
      store.set('pq.records', records);
    }
    lastReport = { g, r };
    show('result');
    $('result').scrollTop = 0;

    const hands = { both: '', R: '右手', L: '左手' }[g.hands];
    const bars = g.piece.bars;
    $('resSong').replaceChildren(...[g.song.title, hands, g.whole ? '' : C.sectionsOf(g.score).find((p) => p.from === g.from && p.to === g.to)?.name || `第 ${bars[0].label}–${bars.at(-1).label} 小節`,
      g.mode === 'timed' ? `BPM ${g.bpm}` : g.metro ? `自由彈，節拍器 BPM ${g.bpm}` : `自由彈，平均 BPM ${Math.round(r.bpm / g.unit)}`].filter(Boolean).map((t) => el('span', { textContent: t })));
    const grade = $('grade');
    grade.textContent = r.grade;
    grade.dataset.g = r.grade;
    grade.classList.remove('slam');
    void grade.offsetWidth;
    grade.classList.add('slam');
    $('resTotal').textContent = r.total.toFixed(1);
    const badges = [];
    if (g.demo) badges.push(['電腦示範，不列入紀錄', 'plain']);
    else {
      if (r.fullCombo) badges.push(['全曲無失誤', '']);
      if (row.whole && g.hands === 'both' && prev && r.total > prev.total) badges.push([`新紀錄 +${(r.total - prev.total).toFixed(1)}`, '']);
      if (!r.complete) badges.push([`只彈到第 ${r.reachedBar} 小節，不列入最佳紀錄`, 'plain']);
    }
    $('resBadge').replaceChildren(...badges.map(([t, c]) => el('span', { textContent: t, className: c })));

    drawRadar(r.axes, g.demo ? null : prev?.axes, g.mode === 'free');
    const names = [...(g.mode === 'free' ? [] : ['PERFECT', 'GREAT', 'GOOD', 'BAD'].map((k) => [k, k])), ['MISS', '漏音'], ['WRONG', '錯音']];
    $('counts').replaceChildren(...[...names.map(([k, n]) => [n, r.counts[k]]), ['最長連擊', r.maxCombo], ['彈對', `${r.hits}/${r.notes}`]]
      .map(([n, v]) => el('div', { className: (n === '漏音' || n === '錯音') && v ? 'bad' : '' }, el('dt', { textContent: n }), el('dd', { textContent: v }))));
    $('tips').replaceChildren(...r.tips.map((t) => el('li', { textContent: t })));
    $('weakBtn').hidden = !r.weak;
    $('c8Hint').hidden = Midi.status !== 'ready';
    drawBars(r);

    const bias = $('biasNote');
    bias.hidden = !(g.mode === 'timed' && !g.demo && Math.abs(r.bias) >= 25 && r.hits >= 12);
    if (!bias.hidden) {
      const btn = el('button', { className: 'text-btn', type: 'button', textContent: '套用補償', onclick: () => {
        prefs.offset = Math.max(-50, Math.min(250, prefs.offset + r.bias));
        savePrefs();
        bias.replaceChildren(`已把延遲補償設成 ${prefs.offset} 毫秒，下次開始生效。`);
      } });
      bias.replaceChildren(`你整體${r.bias > 0 ? '晚' : '早'}了 ${Math.abs(r.bias)} 毫秒。如果彈的時候覺得有對準，多半是藍牙或喇叭的延遲。`, btn);
    }
    drawResultSheet(g, r);
  }

  function drawRadar(axes, prev, free) {
    const s = $('radar');
    const cx = 220;
    const cy = 188;
    const R = 122;
    const list = C.AXES;
    const at = (i, v) => {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / list.length;
      return [cx + Math.cos(a) * R * (v / 100), cy + Math.sin(a) * R * (v / 100)];
    };
    const ring = (v) => list.map((_, i) => at(i, v).join(',')).join(' ');
    s.replaceChildren();
    s.setAttribute('aria-label', list.map((a) => `${a.name} ${axes[a.key] ?? '沒有資料'}`).join('，'));
    s.append(svg('polygon', { points: ring(100), fill: '#0d141c', stroke: '#2b3d50', 'stroke-width': 1.5 }));
    for (const v of [25, 50, 75]) s.append(svg('polygon', { points: ring(v), fill: 'none', stroke: '#1f2c3a' }));
    list.forEach((_, i) => { const [x, y] = at(i, 100); s.append(svg('line', { x1: cx, y1: cy, x2: x, y2: y, stroke: '#1f2c3a' })); });
    // 沒有資料的軸直接跳過，不畫成 0 分
    const shape = (ax) => list.map((a, i) => (ax[a.key] === null || ax[a.key] === undefined ? null : [i, ax[a.key]])).filter(Boolean);
    const points = (ax, k = 1) => shape(ax).map(([i, v]) => at(i, v * k).join(',')).join(' ');
    const now = svg('polygon', { points: points(axes), class: 'now', fill: '#38d0ff', 'fill-opacity': 0.2, stroke: '#38d0ff', 'stroke-width': 2.5, 'stroke-linejoin': 'round' });
    s.append(now);
    if (prev) s.append(svg('polygon', { points: points(prev), fill: 'none', stroke: '#ffa63d', 'stroke-width': 2, 'stroke-dasharray': '5 5', 'stroke-linejoin': 'round' }));
    const dots = shape(axes).map(([i, v]) => {
      const [x, y] = at(i, v);
      const c = svg('circle', { cx: x, cy: y, r: 5, fill: '#38d0ff', stroke: '#0d141c', 'stroke-width': 2 });
      s.append(c);
      return c;
    });
    const note = $('axisNote');
    const idle = [free ? '自由彈只用音準算分，其他五項給你參考。' : '', prev ? '青色是這次，橘色虛線是之前的最佳成績' : '點軸的名稱看說明'].join('');
    note.textContent = idle;
    list.forEach((a, i) => {
      const [x, y] = at(i, 100);
      const side = Math.abs(x - cx) < 5 ? 0 : Math.sign(x - cx);
      const anchor = side === 0 ? 'middle' : side > 0 ? 'start' : 'end';
      const lx = x + side * 14;
      const ly = side === 0 ? (y < cy ? y - 36 : y + 24) : y - 4;
      const g = svg('g', { class: 'axis', tabindex: 0 });
      const v = axes[a.key];
      g.append(svg('rect', { x: side > 0 ? lx - 6 : side < 0 ? lx - 70 : lx - 38, y: ly - 20, width: 76, height: 50, fill: 'transparent' }));
      g.append(svg('text', { x: lx, y: ly, 'text-anchor': anchor, 'font-size': 17, 'font-weight': 600 }, a.name));
      g.append(svg('text', { x: lx, y: ly + 23, 'text-anchor': anchor, class: 'v' }, v ?? '—'));
      const tell = () => {
        note.textContent = v === null ? `${a.name}：這次的資料不夠，沒有列入總分` : `${a.name} ${v}：${a.about}${prev?.[a.key] != null ? `（之前最佳 ${prev[a.key]}）` : ''}`;
      };
      g.addEventListener('pointerenter', tell);
      g.addEventListener('click', tell);
      g.addEventListener('focus', tell);
      s.append(g);
    });
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const t0 = performance.now() + 250;
      const grow = (t) => {
        const p = Math.min(1, Math.max(0, (t - t0) / 600));
        const k = 1 - (1 - p) ** 3;
        now.setAttribute('points', points(axes, k));
        shape(axes).forEach(([i, v], j) => { const [x, y] = at(i, v * k); dots[j].setAttribute('cx', x); dots[j].setAttribute('cy', y); });
        if (p < 1 && now.isConnected) requestAnimationFrame(grow);
      };
      grow(performance.now());
    }
  }

  function describeBar(b) {
    const parts = [];
    if (b.score === null) return `第 ${b.label} 小節：沒有要彈的音`;
    if (b.miss) parts.push(`漏 ${b.miss} 個音`);
    if (b.wrong) parts.push(`錯 ${b.wrong} 個音`);
    if (b.stall) parts.push(`停頓 ${b.stall} 次`);
    if (Math.abs(b.drift) > 0.03) parts.push(`平均${b.drift > 0 ? '晚' : '早'} ${Math.round(Math.abs(b.drift) * 1000)} 毫秒`);
    return `第 ${b.label} 小節 ${b.score} 分：${parts.join('、') || '沒有明顯問題'}`;
  }

  function drawBars(r) {
    const step = Math.max(1, Math.ceil(r.bars.length / 24));
    const buttons = r.bars.map((b, i) => {
      const btn = el('button', { type: 'button', className: b.score !== null && b.score < 70 ? 'low' : '' },
        el('div', { className: 'col' }, b.score === null ? null : el('i')),
        el('small', { textContent: i % step === 0 ? b.label : '' }));
      if (b.score !== null) btn.querySelector('i').style.height = `${Math.max(3, b.score)}%`;
      btn.setAttribute('aria-label', describeBar(b));
      const pick = () => {
        for (const x of buttons) x.setAttribute('aria-pressed', x === btn);
        $('barNote').textContent = describeBar(b);
      };
      btn.addEventListener('pointerenter', pick);
      btn.addEventListener('click', pick);
      btn.addEventListener('focus', pick);
      return btn;
    });
    $('bars').replaceChildren(...buttons);
    $('barNote').textContent = r.bars.some((b) => b.score !== null && b.score < 70) ? '紅色是低於 70 分的小節，點一下看細節' : '點小節看細節';
  }

  async function drawResultSheet(g, r) {
    const box = $('resSheet');
    box.replaceChildren();
    if (!g.song.xml || g.demo) return;
    const legend = el('div', { className: 'legend' }, ...[['hit', '彈對'], ...(g.mode === 'free' ? [] : [['late', '早了或晚了']]), ['miss', '漏掉或彈錯']].map(([k, t]) => {
      const i = el('i');
      i.style.background = MARK[k];
      return el('span', {}, i, t);
    }));
    const host = el('div');
    box.append(legend, host);
    try {
      const s = new Sheet(host);
      await s.load(g.song.xml, prefs.zoom / 100);
      const order = { hit: 0, late: 1, miss: 2 };
      const worst = new Map();
      for (const ev of g.piece.events) for (const n of ev.notes) {
        const v = r.verdict.get(n.id);
        if (!v) continue;
        const status = v === 'MISS' ? 'miss' : v === 'BAD' || v === 'GOOD' ? 'late' : 'hit';
        const k = `${n.written}:${n.off}:${n.midi}`; // 反覆兩次的音，留比較差的那次
        if (order[status] >= order[worst.get(k) || 'hit']) { worst.set(k, status); s.mark(n, status); }
      }
    } catch (e) { console.error(e); box.replaceChildren(); }
  }

  function saveLog() {
    const { g, r } = lastReport;
    const data = {
      song: g.song.title, mode: g.mode, speed: g.speed, bpm: g.bpm, hands: g.hands, from: g.from, to: g.to, offset: prefs.offset,
      beats: g.metro ? g.beats.map((b) => Math.round(b * 1000)) : undefined, seeks: g.seeks, notes: g.log, pedal: g.pedal, total: r.total, grade: r.grade, axes: r.axes, counts: r.counts, bias: r.bias,
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    el('a', { href: url, download: `${g.song.title}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}.json` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function goHome() { stop(); show('home'); drawSongs(); drawHistory(); refreshSetup(); }

  // ───────── MIDI 連線 ─────────
  function drawMidi() {
    const text = {
      idle: '連接鋼琴', unsupported: '這裡不能接琴', denied: '沒有 MIDI 權限', empty: '找不到鋼琴', ready: Midi.names[0],
    }[Midi.status];
    $('midiChip').querySelector('span').textContent = text;
    $('midiChip').classList.toggle('on', Midi.status === 'ready');
    $('midiState').textContent = {
      idle: '按「連接」，瀏覽器會問你能不能使用 MIDI 裝置，選允許。',
      unsupported: '這個瀏覽器讀不到 MIDI。',
      denied: 'MIDI 權限被擋下來了。到瀏覽器的網站設定把 MIDI 改成允許，再按一次連接。',
      empty: '權限沒問題，但沒有看到任何鋼琴。',
      ready: `已連接：${Midi.names.join('、')}`,
    }[Midi.status];
    const help = {
      unsupported: ['電腦：改用 Chrome 或 Edge 開這個網頁。', 'iPad、iPhone：Safari 和 Chrome 都不行，要用支援 Web MIDI 的瀏覽器 app，例如 MIDIWeb Browser。', '沒接琴也能先按「聽示範」看看玩法。'],
      empty: ['打開鋼琴電源。', 'iPad、iPhone：在瀏覽器 app 裡的藍牙 MIDI 選單連 FP-30X，不是在 iOS 的藍牙設定裡配對。', '電腦：用 USB 線接琴背後的 USB COMPUTER 孔。', '接好後這裡會自動更新，沒反應再按一次連接。'],
    }[Midi.status];
    $('midiHelp').replaceChildren(...(help ? [el('ol', {}, ...help.map((t) => el('li', { textContent: t })))] : []));
    $('midiConnect').hidden = Midi.status === 'unsupported' || Midi.status === 'ready';
    $('midiTest').hidden = Midi.status !== 'ready';
  }
  function openMidi() { drawMidi(); if (!$('midiDialog').open) $('midiDialog').showModal(); }
  Midi.onstatus = drawMidi;

  let pulse;
  listen((e) => {
    if (e.source === 'touch' || e.source === 'keys') {
      if (e.type === 'on') { Sound.unlock(); Sound.noteOn(e.midi, e.vel, false); } else Sound.noteOff(e.midi, false);
    }
    if (e.source === 'midi' && e.type === 'on') {
      $('midiChip').classList.add('pulse');
      clearTimeout(pulse);
      pulse = setTimeout(() => $('midiChip').classList.remove('pulse'), 160);
      $('midiTest').textContent = `收到 ${DO[e.midi % 12]}（${ABC[e.midi % 12]}${Math.floor(e.midi / 12) - 1}），力度 ${e.vel}`;
      if ($('midiDialog').open) return;
      if (screen() === 'result' && e.midi === 108) { start({ tempo: lastReport.g.tempo }); return; }
      if (screen() === 'result' && e.midi === 21) { goHome(); return; }
    }
    if (screen() === 'play') onPlayNote(e);
  });

  // ───────── 事件 ─────────
  for (const name of ['mode', 'hands', 'view']) {
    for (const r of document.querySelectorAll(`input[name="${name}"]`)) r.addEventListener('change', () => { prefs[name] = r.value; savePrefs(); refreshSetup(); });
  }
  $('bpm').addEventListener('change', (e) => setBpm(e.target.valueAsNumber));
  $('bpm').addEventListener('focus', (e) => e.target.select());
  $('bpm').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
  $('bpmReset').addEventListener('click', () => setBpm(scoreBpm().bpm));
  for (const [id, step] of [['bpmDown', -1], ['bpmUp', 1]]) {
    // 按一下動 1，按住連續動
    const nudge = () => setBpm($('bpm').valueAsNumber + step);
    let timer;
    const release = () => clearTimeout(timer);
    $(id).addEventListener('click', (e) => { if (e.detail === 0) nudge(); }); // 鍵盤操作
    $(id).addEventListener('pointerdown', () => {
      nudge();
      const again = () => { nudge(); timer = setTimeout(again, 55); };
      timer = setTimeout(again, 420);
    });
    for (const t of ['pointerup', 'pointerleave', 'pointercancel']) $(id).addEventListener(t, release);
    $(id).addEventListener('contextmenu', (e) => e.preventDefault());
  }

  const volumes = document.querySelectorAll('[data-vol]');
  let previewAt = 0;
  function drawMetro() {
    Object.assign(Sound.metro, { volume: prefs.volume, tone: prefs.tone });
    for (const v of volumes) v.value = prefs.volume;
    for (const o of document.querySelectorAll('[data-vol-out]')) o.textContent = prefs.volume ? `音量 ${prefs.volume}` : '靜音';
    $('tone').value = prefs.tone;
    for (const r of document.querySelectorAll('input[name="accent"]')) r.checked = (r.value === 'on') === prefs.accent;
  }
  function preview() {
    if (performance.now() - previewAt < 140) return;
    previewAt = performance.now();
    Sound.unlock();
    tick(performance.now(), 2);
  }
  /** 照現在的拍號和 BPM 試聽一小節 */
  let trial = [];
  function previewBar() {
    Sound.unlock();
    for (const n of trial) n?.disconnect();
    const m = current.score.measures[section.from];
    const beats = Math.max(2, Math.round((m.num * 4) / m.den / C.beatUnit(m.num, m.den)));
    const gap = Math.min(600, Math.max(220, 60000 / $('bpm').valueAsNumber));
    const t = performance.now() + 60;
    trial = Array.from({ length: beats }, (_, i) => tick(t + i * gap, i ? 1 : 2));
  }
  for (const v of volumes) v.addEventListener('input', () => { prefs.volume = Number(v.value); savePrefs(); drawMetro(); preview(); });
  for (const r of document.querySelectorAll('input[name="accent"]')) r.addEventListener('change', () => { prefs.accent = r.value === 'on'; savePrefs(); previewBar(); });
  $('tone').addEventListener('change', (e) => { prefs.tone = e.target.value; savePrefs(); drawMetro(); preview(); });
  $('accompany').addEventListener('change', (e) => { prefs.accompany = e.target.checked; savePrefs(); });
  $('metronome').addEventListener('change', (e) => { prefs[METRO[prefs.mode]] = e.target.checked; savePrefs(); refreshSetup(); });
  $('repeats').addEventListener('change', (e) => {
    prefs.repeats = e.target.checked;
    songs = songs.map((s) => parseSong(s));
    select(songs.find((s) => s.id === current.id));
  });
  $('from').addEventListener('change', (e) => { section.from = Number(e.target.value); section.to = Math.max(section.to, section.from); refreshSetup(); });
  $('to').addEventListener('change', (e) => { section.to = Number(e.target.value); section.from = Math.min(section.to, section.from); refreshSetup(); });
  $('wholeSong').addEventListener('click', () => { section.from = 0; section.to = current.score.measures.length - 1; refreshSetup(); });
  $('startBtn').addEventListener('click', () => start());
  $('demoBtn').addEventListener('click', () => start({ demo: true }));
  $('importBtn').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', (e) => { importFiles([...e.target.files]); e.target.value = ''; });
  $('removeSong').addEventListener('click', async (e) => {
    if (e.target.textContent !== '再按一次就移除') { e.target.textContent = '再按一次就移除'; return; }
    const gone = current;
    songs = songs.filter((s) => s !== gone);
    delete records[gone.id];
    store.set('pq.records', records);
    select(songs[0]);
    await db.del(gone.id).catch(() => {});
  });

  $('pauseBtn').addEventListener('click', pause);
  $('resumeBtn').addEventListener('click', resume);
  $('restartBtn').addEventListener('click', () => start({ demo: game?.demo, tempo: game?.tempo }));
  $('quitBtn').addEventListener('click', goHome);
  $('finishBtn').addEventListener('click', finish);
  $('againBtn').addEventListener('click', () => start({ demo: lastReport?.g.demo, tempo: lastReport?.g.tempo }));
  $('homeBtn').addEventListener('click', goHome);
  $('saveLog').addEventListener('click', saveLog);
  $('weakBtn').addEventListener('click', () => {
    const { weak } = lastReport.r;
    section.from = weak.from;
    section.to = weak.to;
    // 只有這次放慢到八成，不動選曲頁設定的 BPM
    start({ tempo: Math.max(0.4, lastReport.g.tempo * 0.8) });
  });
  document.addEventListener('keydown', (e) => {
    if (screen() === 'play' && reader) { readKey(e); return; }
    if (screen() !== 'play' || (e.code !== 'Escape' && e.code !== 'Space')) return;
    if (e.target.tagName === 'BUTTON' && e.code === 'Space') return;
    e.preventDefault();
    if (game?.paused) resume(); else pause();
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });

  $('midiChip').addEventListener('click', () => { openMidi(); if (Midi.status === 'idle') Midi.connect(); });
  $('midiConnect').addEventListener('click', () => Midi.connect());
  for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => b.closest('dialog').close());

  const drawSettings = () => {
    $('piano').checked = prefs.piano;
    $('offset').value = prefs.offset;
    $('offsetOut').textContent = `${prefs.offset} 毫秒`;
    $('zoom').value = prefs.zoom;
    $('zoomOut').textContent = `${prefs.zoom}%`;
    for (const r of document.querySelectorAll('input[name="labels"]')) r.checked = r.value === prefs.labels;
  };
  $('openSettings').addEventListener('click', () => { drawSettings(); $('settings').showModal(); });
  $('piano').addEventListener('change', (e) => { prefs.piano = e.target.checked; savePrefs(); });
  $('sheetBox').addEventListener('click', (e) => { if (reader) readTap(e); else pick(e); });
  $('sheetBox').addEventListener('pointerdown', (e) => { swipe = reader && e.isPrimary ? { x: e.clientX, y: e.clientY } : null; });
  $('sheetBox').addEventListener('pointerup', readSwipe);
  $('sheetBox').addEventListener('pointercancel', () => { swipe = null; });
  $('readPrev').addEventListener('click', () => showPage(reader.page - 1));
  $('readNext').addEventListener('click', () => showPage(reader.page + 1));
  $('readExit').addEventListener('click', goHome);
  $('readMetro').addEventListener('click', () => { prefs.readMetro = !prefs.readMetro; savePrefs(); Sound.unlock(); readMetro(); });
  $('offset').addEventListener('input', (e) => { prefs.offset = Number(e.target.value); savePrefs(); drawSettings(); });
  $('zoom').addEventListener('input', (e) => { prefs.zoom = Number(e.target.value); savePrefs(); drawSettings(); });
  for (const r of document.querySelectorAll('input[name="labels"]')) r.addEventListener('change', () => { prefs.labels = r.value; savePrefs(); });

  // 聲音被系統中斷（換藍牙輸出、來電）後，點畫面任何地方都能救回來
  for (const type of ['pointerup', 'touchend']) addEventListener(type, () => { if (Sound.ctx && !Sound.alive()) { Sound.unlock(); if (game) game.muted = false; if (reader) reader.muted = false; } }, true);

  let dragDepth = 0;
  addEventListener('dragenter', (e) => { if (screen() === 'home' && e.dataTransfer?.types.includes('Files')) { dragDepth++; document.body.classList.add('drop'); } });
  addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('drop'); } });
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('drop');
    if (screen() === 'home') importFiles([...e.dataTransfer.files]);
  });

  let resizeTimer;
  addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (game?.sheetOn) { sheet.render(prefs.zoom / 100); fitSheet(); Object.assign(game, { cursorEv: null, system: null, scrollLine: undefined, firstLine: undefined, row: undefined, hold: 0 }); } else if (reader) { sheet.render(prefs.zoom / 100); paginate(reader.measure); } }, 200);
  });

  globalThis.PQ = { start, setBpm, get game() { return game; }, get reader() { return reader; }, get report() { return lastReport?.r; }, prefs, section, records, importFiles };
  drawMidi();
  drawMetro();
  loadLibrary();
  Midi.autoConnect();
})();
