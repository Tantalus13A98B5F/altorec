'use strict';

async function importScore(file, metadata) {
  if (/\.mscz$/i.test(file.name)) return parseMSCZ(await file.arrayBuffer(), metadata);
  if (/\.mscx$/i.test(file.name)) return parseMSCX(await file.text(), metadata);
  throw new Error('Choose an .mscx or .mscz file.');
}

async function parseMSCZ(bytes, metadata) {
  let zip;
  try { zip = await JSZip.loadAsync(bytes); }
  catch { throw new Error('Invalid or damaged MuseScore archive.'); }
  // MuseScore stores the full score at the root, with parts in subfolders.
  const scores = zip.file(/^[^/]+\.mscx$/i);
  if (scores.length !== 1) throw new Error('Expected one main MSCX score in the archive.');
  let xml;
  try { xml = await scores[0].async('string'); }
  catch { throw new Error('Cannot decompress the main score.'); }
  return parseMSCX(xml, metadata);
}

function readSignature(signature) {
  const value = signature.querySelector('concertKey, accidental, subtype')?.textContent.trim();
  const mode = signature.querySelector('mode')?.textContent.trim() || 'major';
  if (!/^-?[0-7]$/.test(value) || !['major', 'minor', 'unknown'].includes(mode) ||
      signature.querySelector('KeySym, custom'))
    throw new Error('Unsupported key signature. Use a standard major or minor key.');
  return keyCode({ fifths: Number(value), minor: mode === 'minor' });
}

// Printed titles can differ from MuseScore's default document metadata.
// Keep them on one line so imported text cannot introduce extra ABC fields.
function scoreTitle(score) {
  const clean = node => (node?.textContent || '').replace(/\s+/g, ' ').trim();
  for (const block of score.querySelectorAll(':scope > Staff > VBox > Text')) {
    if (clean(block.querySelector('style')).toLowerCase() !== 'title') continue;
    const title = clean(block.querySelector('text'));
    if (title) return title;
  }
  for (const name of ['workTitle', 'movementTitle']) {
    const title = clean(score.querySelector(':scope > metaTag[name="' + name + '"]'));
    if (title && !/^untitled( score)?$/i.test(title)) return title;
  }
  return '';
}

function parseMSCX(xml, metadata = {}) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const score = doc.querySelector('museScore > Score');
  if (doc.querySelector('parsererror') || doc.documentElement.tagName !== 'museScore' || !score)
    throw new Error('Invalid MuseScore XML.');
  // Part > Staff describes an instrument, not its measures.
  const staves = score.querySelectorAll(':scope > Staff');
  if (staves.length !== 1) throw new Error('Expected one melody staff. Export a single part.');
  const staff = staves[0];

  const pitchedVoices = new Set();
  for (const measure of staff.querySelectorAll(':scope > Measure')) {
    measure.querySelectorAll(':scope > voice').forEach((voice, index) => {
      if (voice.querySelector('Chord')) pitchedVoices.add(index);
    });
  }
  if (pitchedVoices.size > 1) throw new Error('Multiple pitched voices. Export one melody voice.');

  if (staff.querySelector('MeasureRepeat, RepeatMeasure, multiMeasureRest, voice > location, grace, acciaccatura, appoggiatura'))
    throw new Error('Unsupported repeats, timing offsets or grace notes. Simplify the score first.');

  let key = 'C', tiedPitch = null;
  const bars = [];
  // Rest offsets are for layout only, never inputs to the optimizer.
  metadata.rests = [];
  for (const measure of staff.querySelectorAll(':scope > Measure')) {
    const bar = [];
    const number = bars.push(bar);
    const rests = [];
    metadata.rests.push(rests);
    const voices = measure.querySelectorAll(':scope > voice');
    if (!voices.length) throw new Error('Expected MuseScore 3/4 voices in measure ' + number + '.');
    for (const signature of measure.querySelectorAll('KeySig')) {
      const next = readSignature(signature);
      if ((number > 1 || signature.parentElement.querySelector('Chord ~ KeySig')) && next !== key)
        throw new Error('Key changes are not supported in measure ' + number + '.');
      key = next;
    }
    voices.forEach((voice, index) => {
      if (!pitchedVoices.has(index)) return;
      for (const chord of voice.querySelectorAll(':scope > Chord, :scope > Rest')) {
        if (chord.tagName === 'Rest') {
          if (tiedPitch !== null) throw new Error('Tie interrupted by a rest in measure ' + number + '.');
          rests.push(bar.length);
          continue;
        }
        const notes = chord.querySelectorAll(':scope > Note');
        if (notes.length !== 1) throw new Error('Expected one note per chord in measure ' + number + '.');
        const note = notes[0];
        // Native pitch already includes octave, key and inherited accidentals.
        // tpc and Accidental describe spelling, not another pitch adjustment.
        const raw = note.querySelector(':scope > pitch')?.textContent.trim();
        if (!/^\d+$/.test(raw)) throw new Error('Invalid MIDI pitch in measure ' + number + '.');
        if (Number(note.querySelector('tuning')?.textContent || 0) !== 0)
          throw new Error('Microtonal tuning is not supported.');
        const pitch = Number(raw);
        const incoming = note.querySelector('Spanner[type="Tie"] > prev, endSpanner');
        const outgoing = note.querySelector('Spanner[type="Tie"] > next, :scope > Tie');
        if (tiedPitch !== null ? tiedPitch !== pitch : incoming)
          throw new Error('Unmatched tie in measure ' + number + '.');
        if (tiedPitch === null) bar.push(pitch);
        tiedPitch = outgoing ? pitch : null;
      }
    });
  }
  if (tiedPitch !== null) throw new Error('Unfinished tie at the end of the score.');
  metadata.title = scoreTitle(score);
  return normalizeMelody({ key, bars });
}
