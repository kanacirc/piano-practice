/*
 * 內建練習曲（皆為公版曲）。用簡短記法寫，再轉成 MusicXML。
 *   "C5:1"＝C5 一拍、"[C3 G3]:2"＝和弦兩拍、"R:1"＝休止一拍
 */
(function (root) {
  'use strict';

  const TYPES = { 4: ['whole'], 3: ['half', 1], 2: ['half'], 1.5: ['quarter', 1], 1: ['quarter'], 0.75: ['eighth', 1], 0.5: ['eighth'], 0.25: ['16th'] };
  const ALTER = { '#': 1, b: -1, '': 0 };

  function notesXml(line, staff, voice) {
    return line.match(/\[[^\]]+\]:[\d.]+|\S+/g).map((tok) => {
      const cut = tok.lastIndexOf(':');
      const dur = Number(tok.slice(cut + 1));
      const names = tok.slice(0, cut).replace(/[[\]]/g, '').split(/\s+/);
      const [type, dot] = TYPES[dur];
      const tail = `<duration>${dur * 4}</duration><voice>${voice}</voice><type>${type}</type>${dot ? '<dot/>' : ''}<staff>${staff}</staff>`;
      return names.map((name, i) => {
        if (name === 'R') return `<note><rest/>${tail}</note>`;
        const [, step, acc, oct] = name.match(/^([A-G])([#b]?)(\d)$/);
        const alter = ALTER[acc] ? `<alter>${ALTER[acc]}</alter>` : '';
        return `<note>${i ? '<chord/>' : ''}<pitch><step>${step}</step>${alter}<octave>${oct}</octave></pitch>${tail}</note>`;
      }).join('');
    }).join('');
  }

  function toXml({ title, composer, time: [beats, unit], fifths = 0, bpm, rh, lh, dyn = {} }) {
    const measures = rh.map((line, i) => {
      const attrs = i ? '' : `<attributes><divisions>4</divisions><key><fifths>${fifths}</fifths></key><time><beats>${beats}</beats><beat-type>${unit}</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes><direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${bpm}</per-minute></metronome></direction-type><staff>1</staff><sound tempo="${bpm}"/></direction>`;
      const mark = dyn[i + 1] ? `<direction placement="below"><direction-type><dynamics><${dyn[i + 1]}/></dynamics></direction-type><staff>1</staff></direction>` : '';
      const back = `<backup><duration>${((beats * 4) / unit) * 4}</duration></backup>`;
      const end = i === rh.length - 1 ? '<barline location="right"><bar-style>light-heavy</bar-style></barline>' : '';
      return `<measure number="${i + 1}">${attrs}${mark}${notesXml(line, 1, 1)}${back}${notesXml(lh[i], 2, 5)}${end}</measure>`;
    }).join('\n');
    return `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0"><work><work-title>${title}</work-title></work><identification><creator type="composer">${composer}</creator></identification><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">
${measures}
</part></score-partwise>`;
  }

  const starA = ['C4:1 C4:1 G4:1 G4:1', 'A4:1 A4:1 G4:2', 'F4:1 F4:1 E4:1 E4:1', 'D4:1 D4:1 C4:2'];
  const starAL = ['[C3 G3]:2 [E3 G3]:2', '[F3 A3]:2 [E3 G3]:2', '[D3 A3]:2 [C3 G3]:2', '[G2 F3]:2 [C3 E3]:2'];
  const starB = ['G4:1 G4:1 F4:1 F4:1', 'E4:1 E4:1 D4:2'];
  const starBL = ['[C3 E3]:2 [B2 D3]:2', '[C3 G3]:2 [G2 B2]:2'];

  const odeA = ['E4:1 E4:1 F4:1 G4:1', 'G4:1 F4:1 E4:1 D4:1', 'C4:1 C4:1 D4:1 E4:1'];
  const odeAL = ['[C3 G3]:4', '[B2 G3]:4', '[A2 E3]:4'];

  const minuetA = [
    'D5:1 G4:.5 A4:.5 B4:.5 C5:.5', 'D5:1 G4:1 G4:1', 'E5:1 C5:.5 D5:.5 E5:.5 F#5:.5', 'G5:1 G4:1 G4:1',
    'C5:1 D5:.5 C5:.5 B4:.5 A4:.5', 'B4:1 C5:.5 B4:.5 A4:.5 G4:.5',
  ];

  root.PianoSongs = [
    {
      id: 'builtin-twinkle', level: 1,
      xml: toXml({
        title: '小星星', composer: '法國民謠（簡易編配）', time: [4, 4], bpm: 96,
        rh: [...starA, ...starB, ...starB, ...starA],
        lh: [...starAL, ...starBL, ...starBL, ...starAL],
        dyn: { 1: 'mf', 5: 'p', 9: 'f' },
      }),
    },
    {
      id: 'builtin-ode', level: 2,
      xml: toXml({
        title: '歡樂頌', composer: '貝多芬（簡易編配）', time: [4, 4], bpm: 112,
        rh: [...odeA, 'E4:1.5 D4:.5 D4:2', ...odeA, 'D4:1.5 C4:.5 C4:2',
          'D4:1 D4:1 E4:1 C4:1', 'D4:1 E4:.5 F4:.5 E4:1 C4:1', 'D4:1 E4:.5 F4:.5 E4:1 D4:1', 'C4:1 D4:1 G3:2',
          ...odeA, 'D4:1.5 C4:.5 C4:2'],
        lh: [...odeAL, '[C3 G3]:2 [G2 G3]:2', ...odeAL, '[G2 F3]:2 [C3 E3]:2',
          '[B2 G3]:2 [C3 G3]:2', '[B2 G3]:2 [C3 G3]:2', '[B2 G3]:2 [C3 G3]:2', '[A2 F3]:2 [G2 B2]:2',
          ...odeAL, '[G2 F3]:2 [C3 E3]:2'],
        dyn: { 1: 'mf', 9: 'p', 13: 'f' },
      }),
    },
    {
      id: 'builtin-minuet', level: 3,
      xml: toXml({
        title: 'G 大調小步舞曲（前 16 小節）', composer: 'Petzold（舊傳為巴赫）', time: [3, 4], fifths: 1, bpm: 108,
        rh: [...minuetA, 'F#4:1 G4:.5 A4:.5 B4:.5 G4:.5', 'A4:3', ...minuetA, 'A4:1 B4:.5 A4:.5 G4:.5 F#4:.5', 'G4:3'],
        lh: ['[G3 B3 D4]:2 A3:1', 'B3:3', 'C4:3', 'B3:3', 'A3:3', 'G3:3', 'D4:1 B3:1 G3:1', 'D4:1 D3:.5 C4:.5 B3:.5 A3:.5',
          'B3:2 A3:1', 'G3:1 B3:1 G3:1', 'C4:3', 'B3:1 C4:.5 B3:.5 A3:.5 G3:.5', 'A3:2 F#3:1', 'G3:2 B3:1', 'C4:1 D4:1 D3:1', 'G3:2 G2:1'],
      }),
    },
  ];
})(typeof globalThis !== 'undefined' ? globalThis : this);
