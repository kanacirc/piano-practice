/* 畫面：Stage＝落下音符與鍵盤（canvas）；Sheet＝五線譜（OpenSheetMusicDisplay） */
(function (root) {
  'use strict';

  // osview 色票；HAND 每手三色：亮邊、面、黑鍵用的深面
  const BG = '#0a1017';
  const INK = '#04131a';
  const TEXT = '#e6edf3';
  const CYAN = '#38d0ff';
  const RED = '#ff6b6b';
  const KEY = '#cfd9e3';
  const NOTE_INK = '#1f1c17'; // 譜印在紙色底上，底色見 style.css 的 --paper
  const HAND = { R: ['#ffa63d', '#d98420', '#8f5714'], L: ['#38d0ff', '#1fa3cf', '#13627f'] };
  const JUDGE = { OK: CYAN, PERFECT: CYAN, GREAT: '#6ee07a', GOOD: '#ffd54a', BAD: RED, MISS: RED, WRONG: RED };
  const ABC = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
  const DO = ['Do', 'Do♯', 'Re', 'Mi♭', 'Mi', 'Fa', 'Fa♯', 'Sol', 'La♭', 'La', 'Si♭', 'Si'];
  const isBlack = (m) => [1, 3, 6, 8, 10].includes(m % 12);
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const DISPLAY = "800 1px 'JetBrains Mono', Consolas, monospace";
  const mono = (px) => DISPLAY.replace('1px', `${px}px`);

  class Stage {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.down = new Map(); // midi → 'R' | 'L' | 'bad'
      this.bits = [];
      this.dents = [];
      this.touches = new Map();
      this.keys = new Map();
      new ResizeObserver(() => this.resize()).observe(canvas);
      const pos = (e) => {
        const r = canvas.getBoundingClientRect();
        return this.keyAt(e.clientX - r.left, e.clientY - r.top);
      };
      canvas.addEventListener('pointerdown', (e) => {
        const midi = pos(e);
        if (midi === null) return;
        this.touches.set(e.pointerId, midi);
        this.onkey?.('on', midi, e.timeStamp || performance.now());
      });
      const up = (e) => {
        const midi = this.touches.get(e.pointerId);
        if (midi === undefined) return;
        this.touches.delete(e.pointerId);
        this.onkey?.('off', midi, performance.now());
      };
      canvas.addEventListener('pointerup', up);
      canvas.addEventListener('pointercancel', up);
    }

    setPiece(piece, { labels = 'none', lanes = true, guide = false, piano = true } = {}) {
      this.piano = piano || lanes;
      this.piece = piece;
      this.labels = labels;
      this.lanes = lanes;
      this.guide = guide;
      this.state = new Map();
      this.down.clear();
      this.bits = [];
      this.dents = [];
      this.combo = 0;
      this.pop = null;
      const all = [...piece.events.flatMap((e) => e.notes), ...piece.ghost].map((n) => n.midi);
      let lo = Math.min(...all) - 2;
      let hi = Math.max(...all) + 2;
      while (hi - lo < 36) { lo -= 1; hi += 1; }
      lo = Math.max(21, lo);
      hi = Math.min(108, hi);
      if (isBlack(lo)) lo--;
      if (isBlack(hi)) hi++;
      this.lo = lo;
      this.hi = hi;
      this.span = Math.min(6, Math.max(2.2, (60 / piece.bpm) * 6)); // 畫面上看得到幾秒
      this.resize();
    }

    resize() {
      const { canvas } = this;
      const dpr = Math.min(2, devicePixelRatio || 1);
      this.w = canvas.clientWidth;
      this.h = canvas.clientHeight;
      if (!this.w || !this.piece) return;
      canvas.width = Math.round(this.w * dpr);
      canvas.height = Math.round(this.h * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const whites = [];
      for (let m = this.lo; m <= this.hi; m++) if (!isBlack(m)) whites.push(m);
      const W = this.w / whites.length;
      this.keyH = this.piano ? Math.min(W * 5.2, this.lanes ? this.h * 0.24 : this.h - 62) : 0;
      this.lineY = this.h - this.keyH - 12;
      this.keys.clear();
      whites.forEach((m, i) => this.keys.set(m, { x: i * W, w: W, black: false }));
      for (let m = this.lo; m <= this.hi; m++) if (isBlack(m)) {
        const left = this.keys.get(m - 1);
        this.keys.set(m, { x: left.x + W - W * 0.31, w: W * 0.62, black: true });
      }
    }

    keyAt(x, y) {
      if (y < this.lineY || !this.piano) return null;
      const inside = [...this.keys].filter(([, k]) => x >= k.x && x < k.x + k.w);
      const black = inside.find(([, k]) => k.black && y < this.lineY + 12 + this.keyH * 0.62);
      return (black || inside.find(([, k]) => !k.black))?.[0] ?? null;
    }

    press(midi, how) { this.down.set(midi, how); }
    release(midi) { this.down.delete(midi); }

    hit(note, verdict) {
      this.state.set(note.id, 'hit');
      const k = this.keys.get(note.midi);
      if (!k) return;
      const now = performance.now();
      this.dents.push({ x: k.x + k.w / 2, w: k.w, at: now, color: HAND[note.hand][0] });
      if (calm.matches || !this.lanes) return;
      const n = verdict === 'PERFECT' || verdict === 'OK' ? 9 : verdict === 'GREAT' ? 5 : 2;
      for (let i = 0; i < n && this.bits.length < 160; i++) {
        this.bits.push({
          x: k.x + k.w / 2, y: this.lineY, vx: (Math.random() - 0.5) * 340, vy: -220 - Math.random() * 300,
          s: 5 + Math.random() * 7, r: Math.random() * 6, at: now, color: i % 3 ? HAND[note.hand][0] : TEXT,
        });
      }
    }
    miss(note) { this.state.set(note.id, 'miss'); }
    /** 退回重彈：從這個 event 起的音符重新算 */
    rewind(evIndex) { for (const e of this.piece.events) if (e.i >= evIndex) for (const n of e.notes) this.state.delete(n.id); }
    say(verdict, sub) { this.pop = { verdict, sub, at: performance.now() }; }

    draw(head, now, expected) {
      const { ctx: c, w, h, lineY, piece } = this;
      if (!piece || !w) return;
      const dt = Math.min(0.05, (now - (this.prev || now)) / 1000);
      this.prev = now;
      c.clearRect(0, 0, w, h);
      if (this.lanes) this.drawLanes(head, now);
      this.drawLine(now);
      if (this.piano) this.drawKeys(expected);
      this.drawBits(dt, now);
      this.drawPop(now);
    }

    drawLanes(head, now) {
      const { ctx: c, w, lineY, piece } = this;
      const top = 60;
      const pps = (lineY - top) / this.span;
      const y = (t) => lineY - (t - head) * pps;
      const end = head + this.span + 0.2;

      c.fillStyle = 'rgba(0,0,0,.24)';
      for (const [, k] of this.keys) if (k.black) c.fillRect(k.x, 0, k.w, lineY);
      c.fillStyle = 'rgba(56,208,255,.14)';
      for (const [m, k] of this.keys) if (m % 12 === 0) c.fillRect(k.x, 0, 1, lineY);

      c.font = mono(14);
      c.textBaseline = 'bottom';
      c.textAlign = 'left';
      for (const b of piece.bars) {
        if (b.t < head - 0.2 || b.t > end) continue;
        c.fillStyle = 'rgba(56,208,255,.26)';
        c.fillRect(0, y(b.t) - 0.5, w, 1);
        c.fillStyle = '#8a98a8';
        c.fillText(b.label, 8, y(b.t) - 4);
      }

      if (this.combo >= 5) {
        const age = calm.matches ? 1 : Math.min(1, (now - (this.comboAt || 0)) / 140);
        const size = Math.min(w * 0.2, 170) * (1.12 - 0.12 * age);
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillStyle = 'rgba(56,208,255,.17)';
        c.font = mono(size);
        c.fillText(this.combo, w / 2, lineY * 0.42);
        c.font = '600 18px system-ui';
        c.fillText('連擊', w / 2, lineY * 0.42 + size * 0.62);
      }

      c.save();
      c.beginPath();
      c.rect(0, 0, w, lineY);
      c.clip();
      for (const n of piece.ghost) if (n.end > head && n.t < end) this.tile(n, y, 'ghost');
      for (const e of piece.events) {
        if (e.t > end) break;
        for (const n of e.notes) if (n.end > head - 0.4) this.tile(n, y, this.state.get(n.id));
      }
      c.restore();
    }

    tile(n, y, state) {
      const c = this.ctx;
      const k = this.keys.get(n.midi);
      if (!k) return;
      const bottom = y(n.t);
      const height = Math.max(16, bottom - y(n.end) - 4);
      const pad = k.black ? 1 : Math.min(3, k.w * 0.08);
      const x = k.x + pad;
      const width = k.w - pad * 2;
      const r = Math.min(7, width / 3);
      c.beginPath();
      c.roundRect(x, bottom - height, width, height, r);
      if (state === 'ghost') {
        c.strokeStyle = 'rgba(138,152,168,.5)';
        c.lineWidth = 1.5;
        c.stroke();
        return;
      }
      const [edge, face, dark] = HAND[n.hand];
      if (state === 'miss') {
        c.fillStyle = 'rgba(255,107,107,.14)';
        c.fill();
        c.lineWidth = 1.5;
        c.strokeStyle = RED;
        c.stroke();
        return;
      }
      // 外圈光暈用半透明粗線畫，不用 shadowBlur（iPad 上會掉幀）
      c.lineWidth = state === 'hit' ? 9 : 6;
      c.globalAlpha = state === 'hit' ? 0.3 : 0.16;
      c.strokeStyle = edge;
      c.stroke();
      c.globalAlpha = 1;
      // 起音那端最亮，往尾端淡出
      const fill = c.createLinearGradient(0, bottom, 0, bottom - Math.max(height, 40));
      const base = state === 'hit' ? '#f1fbff' : k.black ? dark : face;
      fill.addColorStop(0, base);
      fill.addColorStop(1, `${base}${state === 'hit' ? 'b0' : '80'}`);
      c.fillStyle = BG;
      c.fill();
      c.fillStyle = fill;
      c.fill();
      c.lineWidth = 1.5;
      c.strokeStyle = state === 'hit' ? '#ffffff' : edge;
      c.stroke();
      if (this.labels !== 'none' && width >= 15) {
        const text = (this.labels === 'do' ? DO : ABC)[n.midi % 12];
        const size = Math.min(17, width * (text.length > 2 ? 0.42 : text.length > 1 ? 0.55 : 0.72));
        if (height >= size + 4) {
          c.fillStyle = k.black && state !== 'hit' ? '#ffffff' : INK;
          c.font = `700 ${size}px system-ui`;
          c.textAlign = 'center';
          c.textBaseline = 'alphabetic';
          c.fillText(text, x + width / 2, bottom - 7);
        }
      }
    }

    drawLine(now) {
      const { ctx: c, w, lineY } = this;
      const beam = c.createLinearGradient(0, lineY - 34, 0, lineY);
      beam.addColorStop(0, 'rgba(56,208,255,0)');
      beam.addColorStop(1, 'rgba(56,208,255,.22)');
      if (this.lanes) { c.fillStyle = beam; c.fillRect(0, lineY - 34, w, 34); }
      c.fillStyle = '#0d141c';
      c.fillRect(0, lineY, w, 12);
      c.fillStyle = CYAN;
      c.fillRect(0, lineY - 1, w, 3);
      this.dents = this.dents.filter((d) => now - d.at < 260);
      for (const d of this.dents) {
        const p = (now - d.at) / 260;
        const width = d.w * (1 + p * 1.6);
        c.fillStyle = d.color;
        c.globalAlpha = 1 - p;
        c.fillRect(d.x - width / 2, lineY - 3, width, 9);
        if (this.lanes) {
          const up = c.createLinearGradient(0, lineY - 90, 0, lineY);
          up.addColorStop(0, `${d.color}00`);
          up.addColorStop(1, `${d.color}90`);
          c.fillStyle = up;
          c.fillRect(d.x - d.w / 2, lineY - 90, d.w, 90);
        }
        c.globalAlpha = 1;
      }
    }

    drawKeys(expected) {
      const { ctx: c, h, lineY, keyH } = this;
      const y = lineY + 12;
      const want = new Map();
      if (expected) for (const n of expected.notes) if (this.state.get(n.id) !== 'hit') want.set(n.midi, n.hand);
      const paint = (m, k) => {
        const on = this.down.get(m);
        const height = k.black ? keyH * 0.62 : h - y;
        c.beginPath();
        c.roundRect(k.x + 1, y - 6, k.w - 2, height + 6 - (k.black ? 0 : 2), k.black ? 4 : 6);
        c.fillStyle = on === 'bad' ? RED : on ? HAND[on][k.black ? 1 : 0] : k.black ? '#111a24' : KEY;
        c.fill();
        if (k.black) { c.strokeStyle = BG; c.lineWidth = 2; c.stroke(); }
        if (want.has(m) && !on) {
          c.beginPath();
          c.arc(k.x + k.w / 2, y + height - k.w * (k.black ? 0.7 : 0.55), Math.min(11, k.w * 0.28), 0, 7);
          c.fillStyle = HAND[want.get(m)][k.black ? 0 : 1];
          c.fill();
        } else if (!k.black && m % 12 === 0 && k.w > 13) {
          c.fillStyle = '#5a6877';
          c.font = mono(12);
          c.textAlign = 'center';
          c.textBaseline = 'alphabetic';
          c.fillText(`C${m / 12 - 1}`, k.x + k.w / 2, h - 9);
        }
      };
      c.save();
      c.beginPath();
      c.rect(0, y, this.w, h - y);
      c.clip();
      c.fillStyle = BG;
      c.fillRect(0, y, this.w, h - y);
      for (const [m, k] of this.keys) if (!k.black) paint(m, k);
      for (const [m, k] of this.keys) if (k.black) paint(m, k);
      c.restore();
    }

    drawBits(dt, now) {
      const c = this.ctx;
      this.bits = this.bits.filter((b) => now - b.at < 700);
      for (const b of this.bits) {
        b.vy += 1100 * dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        c.save();
        c.translate(b.x, b.y);
        c.rotate(b.r + (now - b.at) / 140);
        c.globalAlpha = 1 - (now - b.at) / 700;
        c.fillStyle = b.color;
        c.fillRect(-b.s / 2, -1, b.s, 2);
        c.restore();
      }
    }

    drawPop(now) {
      if (!this.pop) return;
      const age = now - this.pop.at;
      if (age > 650) return;
      const { ctx: c, w, lineY } = this;
      const { verdict, sub } = this.pop;
      const p = calm.matches ? 1 : Math.min(1, age / 90);
      c.save();
      const small = this.h < 520;
      c.translate(w / 2, this.lanes ? (small ? 88 : 112) : lineY / 2);
      c.scale(1.25 - 0.25 * p, 1.25 - 0.25 * p);
      c.globalAlpha = age > 480 ? 1 - (age - 480) / 170 : 1;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.lineJoin = 'round';
      c.font = mono(this.lanes && !small ? 42 : 28);
      c.lineWidth = 12;
      c.strokeStyle = BG;
      const text = verdict;
      c.strokeText(text, 0, 0);
      c.fillStyle = JUDGE[verdict];
      c.fillText(text, 0, 0);
      if (sub) {
        const x = this.lanes ? 0 : c.measureText(text).width / 2 + 24;
        const y = this.lanes ? 36 : 0;
        c.font = '600 19px system-ui';
        c.lineWidth = 6;
        c.strokeText(sub, x, y);
        c.fillStyle = TEXT;
        c.fillText(sub, x, y);
      }
      c.restore();
    }
  }

  // ───────────────────────── 五線譜 ─────────────────────────

  const MARK = { hit: '#0a78c2', late: '#a07800', miss: '#b8003c' }; // 在紙色底上驗證過色盲辨識度
  const keyOf = (n) => `${n.written}:${Math.round(n.off * 48)}:${n.midi}`;

  class Sheet {
    constructor(host) {
      this.host = host;
      this.marks = new Map();
      this.notes = new Map();
    }
    async load(xml, zoom = 1) {
      const { OpenSheetMusicDisplay } = root.opensheetmusicdisplay;
      this.host.replaceChildren();
      this.marks.clear();
      this.osmd = new OpenSheetMusicDisplay(this.host, {
        autoResize: false, backend: 'svg', drawTitle: false, drawSubtitle: false, drawComposer: false, drawLyricist: false,
        drawPartNames: false, autoBeam: true, disableCursor: true, drawingParameters: 'compacttight',
        defaultColorMusic: NOTE_INK, drawMeasureNumbers: true, drawMetronomeMarks: true,
      });
      // 給 Document 而不是字串：OSMD 會把看起來不像 XML 的短字串當成網址去抓
      const doc = new DOMParser().parseFromString(xml.replace(/^\uFEFF/, '').trim(), 'application/xml');
      if (doc.querySelector('parsererror') || doc.documentElement.nodeName !== 'score-partwise') throw new Error('不是有效的 MusicXML');
      await this.osmd.load(doc);
      this.render(zoom);
    }
    render(zoom = this.zoom) {
      this.zoom = zoom;
      this.osmd.zoom = zoom;
      this.osmd.render();
      this.index();
      for (const [k, status] of this.marks) this.paint(k, status);
    }
    index() {
      this.notes.clear();
      const rows = new Map();
      this.lineOf = []; // 譜上第幾小節 → 在哪一行（那一行的 top）
      const unit = 10 * this.zoom;
      const base = this.host.getBoundingClientRect();
      this.osmd.GraphicSheet.MeasureList.forEach((staves, written) => {
        for (const gm of staves) {
          if (!gm) continue;
          const lines = gm.ParentMusicSystem?.StaffLines;
          if (!lines?.length) continue;
          const top = lines[0].PositionAndShape.AbsolutePosition.y * unit;
          const bottom = (lines[lines.length - 1].PositionAndShape.AbsolutePosition.y + 4) * unit;
          rows.set(top, bottom);
          this.lineOf[written] = top;
          for (const se of gm.staffEntries) for (const ve of se.graphicalVoiceEntries) for (const gn of ve.notes) {
            const src = gn.sourceNote;
            if (!src || src.isRest() || src.IsGraceNote) continue;
            const key = `${written}:${Math.round(se.relInMeasureTimestamp.RealValue * 4 * 48)}:${src.halfTone + 12}`;
            const heads = gn.getNoteheadSVGs?.() || [];
            const el = heads[0] || gn.getSVGGElement?.();
            if (!el) continue;
            const r = el.getBoundingClientRect();
            const old = this.notes.get(key);
            this.notes.set(key, { els: [...(old?.els || []), ...(heads.length ? heads : [el])], x: r.left - base.left + r.width / 2, top, bottom });
          }
        }
      });
      this.lines = [...rows].map(([top, bottom]) => ({ top, bottom })).sort((a, b) => a.top - b.top);
    }
    paint(key, status) {
      const hit = this.notes.get(key);
      if (!hit) return;
      for (const el of hit.els) for (const p of [el, ...el.querySelectorAll('*')]) {
        p.setAttribute('fill', MARK[status] || NOTE_INK);
        p.setAttribute('stroke', MARK[status] || NOTE_INK);
        p.style.fill = MARK[status] || NOTE_INK;
      }
    }
    mark(note, status) {
      const key = keyOf(note);
      if (status) this.marks.set(key, status); else this.marks.delete(key);
      this.paint(key, status);
    }
    clear() {
      for (const k of this.marks.keys()) this.paint(k, null);
      this.marks.clear();
    }
    where(note) { return this.notes.get(keyOf(note)); }
  }

  root.PianoStage = { Stage, Sheet, ABC, DO, MARK };
})(globalThis);
