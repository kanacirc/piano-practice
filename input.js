/* 輸入與聲音：MIDI、螢幕鍵盤／電腦鍵盤、節拍器、簡單音源 */
(function (root) {
  'use strict';

  const listeners = new Set();
  const emit = (e) => listeners.forEach((fn) => fn(e));

  // ───────── MIDI ─────────
  const Midi = {
    access: null,
    status: navigator.requestMIDIAccess ? 'idle' : 'unsupported', // idle | unsupported | denied | empty | ready
    names: [],
    onstatus: () => {},

    async connect() {
      if (!navigator.requestMIDIAccess) return this.set('unsupported');
      try {
        this.access = await navigator.requestMIDIAccess({ sysex: false });
      } catch {
        return this.set('denied');
      }
      this.access.onstatechange = () => this.scan();
      this.scan();
    },
    async autoConnect() {
      try {
        const p = await navigator.permissions.query({ name: 'midi' });
        if (p.state === 'granted') await this.connect();
      } catch { /* 有些瀏覽器查不到 midi 權限，等使用者自己按 */ }
    },
    scan() {
      // Windows 會多一個假的 through 裝置，不算
      const inputs = [...this.access.inputs.values()].filter((i) => i.state !== 'disconnected' && !/through/i.test(i.name || ''));
      for (const i of inputs) i.onmidimessage = (e) => this.message(e);
      this.names = inputs.map((i) => i.name || 'MIDI 裝置');
      this.set(inputs.length ? 'ready' : 'empty');
    },
    set(s) { this.status = s; this.onstatus(); },

    last: new Map(),
    message(e) {
      const now = performance.now();
      // 有些 app 給的 timeStamp 不是同一個時鐘，差太多就改用收到的時間
      const time = e.timeStamp && Math.abs(now - e.timeStamp) < 1000 ? e.timeStamp : now;
      const d = e.data;
      let status = 0;
      for (let i = 0; i < d.length; ) {
        if (d[i] >= 0xf8) { i++; continue; }
        if (d[i] & 0x80) status = d[i++];
        const kind = status & 0xf0;
        if (kind === 0xf0 || !status) break;
        if (kind === 0xc0 || kind === 0xd0) { i++; continue; }
        const a = d[i++];
        const b = d[i++];
        if (a === undefined || b === undefined) break;
        if (kind === 0x90 && b > 0) {
          // 雙音色模式會在兩個頻道送同一個音，只算一次
          if (time - (this.last.get(a) ?? -1e9) < 6) continue;
          this.last.set(a, time);
          emit({ type: 'on', midi: a, vel: b, time, source: 'midi' });
        } else if (kind === 0x80 || kind === 0x90) emit({ type: 'off', midi: a, time, source: 'midi' });
        else if (kind === 0xb0 && a === 64) emit({ type: 'pedal', value: b, time, source: 'midi' });
      }
    },
    get output() {
      return this.access ? [...this.access.outputs.values()].find((o) => o.state !== 'disconnected' && !/through|wavetable/i.test(o.name || '')) : null;
    },
  };

  // ───────── 聲音 ─────────
  const Sound = {
    ctx: null,
    voices: new Map(),
    unlock() {
      this.ctx ??= new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
      if (this.ctx.state !== 'running') this.ctx.resume();
    },
    /** perfTime 是 performance.now() 的時間軸 */
    at(perfTime) { return Math.max(this.ctx.currentTime, this.ctx.currentTime + (perfTime - performance.now()) / 1000); },
    click(perfTime, strong) {
      if (!this.ctx) return;
      const t = this.at(perfTime);
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      o.type = 'square';
      o.frequency.value = strong ? 1760 : 1175;
      g.gain.setValueAtTime(strong ? 0.16 : 0.09, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
      o.connect(g).connect(this.ctx.destination);
      o.start(t);
      o.stop(t + 0.06);
    },
    /** 琴有接就讓琴自己發聲，否則用內建的簡單音色 */
    noteOn(midi, vel, usePiano = true) {
      const out = usePiano && Midi.output;
      if (out) { out.send([0x90, midi, vel]); return; }
      if (!this.ctx) return;
      this.noteOff(midi, false);
      const t = this.ctx.currentTime;
      const f = 440 * 2 ** ((midi - 69) / 12);
      const g = this.ctx.createGain();
      const peak = 0.22 * (vel / 127) ** 1.4;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(peak, t + 0.004);
      g.gain.exponentialRampToValueAtTime(peak * 0.3, t + 0.5);
      g.gain.exponentialRampToValueAtTime(0.0005, t + 3.5);
      const oscs = [['triangle', 1, 1], ['sine', 2, 0.35], ['sine', 3, 0.12]].map(([type, mul, amp]) => {
        const o = this.ctx.createOscillator();
        const a = this.ctx.createGain();
        o.type = type;
        o.frequency.value = f * mul;
        a.gain.value = amp;
        o.connect(a).connect(g);
        o.start(t);
        o.stop(t + 3.6);
        return o;
      });
      g.connect(this.ctx.destination);
      this.voices.set(midi, { g, oscs });
    },
    noteOff(midi, usePiano = true) {
      const out = usePiano && Midi.output;
      if (out) { out.send([0x80, midi, 0]); return; }
      const v = this.voices.get(midi);
      if (!v) return;
      this.voices.delete(midi);
      const t = this.ctx.currentTime;
      v.g.gain.cancelScheduledValues(t);
      v.g.gain.setTargetAtTime(0, t, 0.06);
      for (const o of v.oscs) o.stop(t + 0.4);
    },
    silence() {
      for (const m of [...this.voices.keys()]) this.noteOff(m, false);
      if (Midi.output) Midi.output.send([0xb0, 123, 0]);
    },
  };

  // ───────── 沒接琴時：電腦鍵盤 A–K 兩排當 C4 起的琴鍵 ─────────
  const KEYS = 'KeyA KeyW KeyS KeyE KeyD KeyF KeyT KeyG KeyY KeyH KeyU KeyJ KeyK KeyO KeyL KeyP Semicolon'.split(' ');
  const typing = (e) => e.target.closest?.('select, input, dialog') || e.ctrlKey || e.metaKey || e.altKey;
  window.addEventListener('keydown', (e) => {
    const i = KEYS.indexOf(e.code);
    if (i < 0 || e.repeat || typing(e) || document.body.dataset.screen !== 'play') return;
    emit({ type: 'on', midi: 60 + i, vel: 72, time: e.timeStamp || performance.now(), source: 'keys' });
  });
  window.addEventListener('keyup', (e) => {
    const i = KEYS.indexOf(e.code);
    if (i >= 0) emit({ type: 'off', midi: 60 + i, time: performance.now(), source: 'keys' });
  });

  root.PianoInput = { Midi, Sound, emit, listen: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } };
})(globalThis);
