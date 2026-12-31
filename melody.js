'use strict';

/* ------------------------------------------ pitch spelling: line of fifths */

const LETTERS_BY_FIFTH = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
const LETTER_SEMITONE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const mod = (n, m) => ((n % m) + m) % m;

const spellFromFifth = (p) => ({
  letter: LETTERS_BY_FIFTH[mod(p + 1, 7)],
  alter: Math.floor((p + 1) / 7)
});
const pcFromFifth = (p) => mod(7 * p, 12);
const fifthFromSpelling = (l, a) => LETTERS_BY_FIFTH.indexOf(l) - 1 + 7 * a;
const accidentalString = (a) => (a === 0 ? '' : a > 0 ? '\u266F'.repeat(a) : '\u266D'.repeat(-a));

function spellInKey(midi, keyFifths, minor = false) {
  const pc = mod(midi, 12);
  const raised7 = keyFifths + 8, raised6 = keyFifths + 6;
  let best = null;
  for (let p = keyFifths - 12; p <= keyFifths + 12; p++) {
    if (pcFromFifth(p) !== pc) continue;
    let d = Math.abs(p - keyFifths);
    if (minor && p === raised7) d = 0.5;
    else if (minor && p === raised6) d = 1.5;
    if (!best || d < best.d || (d === best.d && p > best.p)) best = { p, d };
  }
  const { letter, alter } = spellFromFifth(best.p);
  return { letter, alter, octave: (midi - LETTER_SEMITONE[letter] - alter) / 12 - 1, midi };
}
function pitchName(midi, keyFifths, minor = false) {
  const s = spellInKey(midi, keyFifths, minor);
  return s.letter + accidentalString(s.alter) + s.octave;
}
function parseKey(text) {
  const m = /^([A-G])(#{1,2}|b{1,2})?\s*(m|min|minor)?$/i.exec(text.trim());
  if (!m) throw new Error('unrecognised key: "' + text + '"');
  const alter = !m[2] ? 0 : m[2][0] === '#' ? m[2].length : -m[2].length;
  const p = fifthFromSpelling(m[1].toUpperCase(), alter);
  const minor = Boolean(m[3]);
  return { fifths: minor ? p - 3 : p, minor };
}
function keyName(fifths, minor) {
  const { letter, alter } = spellFromFifth(minor ? fifths + 3 : fifths);
  return letter + accidentalString(alter) + (minor ? ' minor' : ' major');
}
function transposeKey(fifths, t) {
  const d = mod(7 * t, 12), a = fifths + d, b = fifths + d - 12;
  return Math.abs(a) <= Math.abs(b) ? a : b;
}
function keySignatureMap(fifths) {
  const map = {};
  const order = fifths >= 0 ? LETTERS_BY_FIFTH : [...LETTERS_BY_FIFTH].reverse();
  for (let i = 0; i < Math.abs(fifths); i++) map[order[i]] = Math.sign(fifths);
  return map;
}

function keyCode({ fifths, minor }) {
  const { letter, alter } = spellFromFifth(fifths + (minor ? 3 : 0));
  return letter + (alter < 0 ? 'b' : '#').repeat(Math.abs(alter)) + (minor ? 'm' : '');
}

function normalizeMelody({ version = 2, key, bars }) {
  if (version !== 2 || typeof key !== 'string' || !Array.isArray(bars) || !bars.every(Array.isArray))
    throw new Error('Invalid melody format.');
  let count = 0;
  for (const bar of bars) {
    for (const pitch of bar) {
      if (!Number.isInteger(pitch) || pitch < 0 || pitch > 127)
        throw new Error('Expected a MIDI pitch from 0 to 127.');
      count++;
    }
  }
  if (!count) throw new Error('No notes found. Enter ABC notes or choose a non-empty score.');
  return { version, key: keyCode(parseKey(key)), bars };
}

// A rest occupies an otherwise empty measure so adjacent pipes never
// collapse into a double bar when the generated ABC is edited.
function melodyToABC({ key, bars }, rests = [], breaks = new Set()) {
  const { fifths, minor } = parseKey(key);
  const events = [];
  bars.forEach((bar, i) => {
    if (i) events.push({ type: 'bar', text: breaks.has(i) ? '|\n' : '|' });
    const offsets = rests[i] || [];
    if (!bar.length && !offsets.length) events.push({ type: 'text', text: 'z' });
    let rest = 0;
    for (let j = 0; j <= bar.length; j++) {
      while (offsets[rest] === j) {
        events.push({ type: 'text', text: 'z' });
        rest++;
      }
      if (j < bar.length) events.push({ type: 'note', midi: bar[j] });
    }
  });
  return render(events, 0, fifths, minor).replace(/^K:.*/, 'K:' + key);
}

/* The melody is read a line at a time. Anything structural — a comment, an
 * information field — has to start its line, which is what real ABC asks for
 * anyway, and it means the note scanner below never has to look out for them
 * mid-phrase. Comments and the fields we don't consume are kept as 'text'
 * events so they survive into the transposed output and into the note list. */
function parseABC(source, layout = {}) {
  let key = { fifths: 0, minor: false }, sig = keySignatureMap(0);
  // The first K: is the tune's key and belongs in the header; any K: after it is
  // a key change, and has to be carried into the output as one — recorded as a
  // distance along the line of fifths so it survives transposition.
  let baseKey = null;
  let title = '';
  const events = [];
  let bar = 1, barAcc = {};
  let lastMeasure = 0;
  // Whitespace is kept verbatim so the output can be laid out exactly like the
  // input, and so the note list can show where the lines and groups fell.
  let pendingSpace = false, pendingBreak = false, pendingText = [];

  const lines = source.split('\n');
  lines.forEach((line, li) => {
    const comment = /^[ \t]*%/.test(line);
    const field = comment ? null : /^[ \t]*([A-Za-z])[ \t]*:[ \t]*(.*)$/.exec(line);

    if (comment || field) {
      let keyChange = false;
      if (comment) {
        events.push({ type: 'text', text: line });
        pendingText.push(line.replace(/^[ \t]*%+[ \t]*/, ''));
      } else if (field[1] === 'K') {
        key = parseKey(field[2]);
        sig = keySignatureMap(key.fifths);
        if (baseKey === null) baseKey = key;
        else { events.push({ type: 'key', line: true, rel: key.fifths - baseKey.fifths, minor: key.minor }); keyChange = true; }
      } else if (field[1] === 'T') {
        title = field[2].trim();
      } else {
        // M:, L:, Q: and friends: not music, but not ours to throw away either.
        events.push({ type: 'text', text: line });
      }
      // A consumed K:/T: line takes its newline with it; a K: that turned into a
      // key change stays on the page, so it keeps its line break.
      const consumed = Boolean(field) && 'KT'.indexOf(field[1]) >= 0 && !keyChange;
      if (li < lines.length - 1 && !consumed) {
        events.push({ type: 'ws', ch: '\n' });
        pendingBreak = true;
      }
      return;
    }

    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      // Bar tokens can start with a colon (:| ) and end with a bracket (|] ), so
      // match the whole run rather than scanning outward from the pipe.
      if (ch === '|' || ch === ':') {
        const bm = /^[:|]+\]?/.exec(line.slice(i));
        if (bm && bm[0].indexOf('|') >= 0) {
          events.push({ type: 'bar', text: bm[0] });
          i += bm[0].length - 1; bar++; barAcc = {}; continue;
        }
      }
      // An inline field is not music: its letters must not be read as notes —
      // [K:G] would otherwise contribute a G. A [K:] does mean something, though,
      // so it changes the key from here on and is kept for the output; the rest
      // ([M:3/4] and friends) are passed through untouched.
      if (ch === '[') {
        const fm = /^\[([A-Za-z]):([^\]]*)\]/.exec(line.slice(i));
        if (fm) {
          if (fm[1] === 'K') {
            key = parseKey(fm[2]);
            sig = keySignatureMap(key.fifths);
            if (baseKey === null) baseKey = key;
            else events.push({ type: 'key', rel: key.fifths - baseKey.fifths, minor: key.minor });
            barAcc = {};
          } else {
            events.push({ type: 'text', text: fm[0] });
          }
          i += fm[0].length - 1; continue;
        }
      }
      if (/\s/.test(ch)) {
        events.push({ type: 'ws', ch });
        pendingSpace = true;
        continue;
      }

      if (ch === 'z' || ch === 'Z') {
        lastMeasure = bar;
        events.push({ type: 'rest', text: ch, bar, nl: pendingBreak, pre: pendingText });
        pendingSpace = pendingBreak = false;
        pendingText = [];
        continue;
      }
      let alter = null;
      while ('^_='.includes(line[i])) {
        if (line[i] === '=') alter = 0;
        else if (line[i] === '^') alter = (alter === null || alter < 0 ? 0 : alter) + 1;
        else alter = (alter === null || alter > 0 ? 0 : alter) - 1;
        i++;
      }
      const nc = line[i];
      if (!nc || !/[A-Ga-g]/.test(nc)) continue;

      const letter = nc.toUpperCase();
      let octave = nc === letter ? 4 : 5;
      while (line[i + 1] === "'" || line[i + 1] === ',') octave += line[++i] === "'" ? 1 : -1;
      while (/[\d/]/.test(line[i + 1] || '')) i++;

      const slot = letter + octave;
      if (alter !== null) barAcc[slot] = alter;
      else if (slot in barAcc) alter = barAcc[slot];
      else alter = sig[letter] || 0;

      events.push({
        type: 'note', midi: 12 * (octave + 1) + LETTER_SEMITONE[letter] + alter, bar,
        sp: pendingSpace, nl: pendingBreak, pre: pendingText
      });
      pendingSpace = pendingBreak = false;
      pendingText = [];
    }

    if (li < lines.length - 1) {
      events.push({ type: 'ws', ch: '\n' });
      pendingBreak = true;
    }
  });

  // Formatting, comments and key-change events belong to the editor only.
  const notes = events.filter((e) => e.type === 'note');
  Object.assign(layout, { title, events });
  const bars = Array.from({ length: Math.max(bar - 1, lastMeasure, notes.at(-1)?.bar || 0) }, () => []);
  for (const note of notes) bars[note.bar - 1].push(note.midi);
  return normalizeMelody({ key: keyCode(baseKey || key), bars });
}

/** Fold a position on the line of fifths back into the keys people write in. */
function normFifths(f) {
  while (f > 6) f -= 12;
  while (f < -6) f += 12;
  return f;
}

function render(events, shift, keyFifths, minor, title) {
  let curF = keyFifths, curM = minor;
  let sig = keySignatureMap(curF);
  let out = '';
  let barAcc = {};
  for (const e of events) {
    if (e.type === 'ws') { out += e.ch; continue; }
    if (e.type === 'text' || e.type === 'rest') { out += e.text; continue; }
    if (e.type === 'bar') { out += e.text; barAcc = {}; continue; }
    // A key change moves the same distance along the line of fifths that the
    // header key moved, so the tune's internal relationships survive the shift.
    if (e.type === 'key') {
      curF = normFifths(keyFifths + e.rel); curM = e.minor;
      sig = keySignatureMap(curF); barAcc = {};
      const name = 'K:' + keyName(curF, curM).replace(' major', '').replace(' minor', 'm');
      out += e.line ? name : '[' + name + ']';
      continue;
    }
    const s = spellInKey(e.midi + shift, curF, curM);
    const slot = s.letter + s.octave;
    const expected = slot in barAcc ? barAcc[slot] : sig[s.letter] || 0;
    let text = '';
    if (s.alter !== expected) {
      text = s.alter === 0 ? '=' : s.alter > 0 ? '^'.repeat(s.alter) : '_'.repeat(-s.alter);
      barAcc[slot] = s.alter;
    }
    text += s.octave >= 5 ? s.letter.toLowerCase() : s.letter;
    if (s.octave >= 6) text += "'".repeat(s.octave - 5);
    if (s.octave <= 3) text += ','.repeat(4 - s.octave);
    out += text;
  }
  const header = (title ? 'T:' + title + '\n' : '') +
    'K:' + keyName(keyFifths, minor).replace(' major', '').replace(' minor', 'm');
  return header + '\n' + out.trim();
}

