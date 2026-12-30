'use strict';

/* The whole state lives in the URL fragment, base64url'd. The fragment rather
 * than a query string because it survives being opened straight off the
 * filesystem, where query params and replaceState are not always allowed. */
function bytesToB64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64ToBytes(t) {
  const bin = atob(t.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/* deflate/inflate via the browser's native streams (no dependency). */
async function deflate(bytes) {
  const cs = new CompressionStream('deflate-raw');
  const output = new Blob([bytes]).stream().pipeThrough(cs);
  return new Uint8Array(await new Response(output).arrayBuffer());
}
async function inflate(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const output = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(output).arrayBuffer());
}

/* Pack a string for the URL. We try compression, but keep whichever of the two
 * is shorter so short melodies (where deflate's overhead loses) never regress.
 * A leading '~' — outside the base64url alphabet — flags the compressed form;
 * its absence means plain base64, so links from before this change still load. */
async function pack(str) {
  const bytes = new TextEncoder().encode(str);
  const plain = bytesToB64(bytes);
  if (typeof CompressionStream === 'undefined') return plain;
  try {
    const comp = '~' + bytesToB64(await deflate(bytes));
    return comp.length < plain.length ? comp : plain;
  } catch (e) {
    return plain;
  }
}
async function unpack(t) {
  if (t[0] === '~') return new TextDecoder().decode(await inflate(b64ToBytes(t.slice(1))));
  return new TextDecoder().decode(b64ToBytes(t));
}

function serializeMelody(melody) {
  return pack(JSON.stringify(normalizeMelody(melody)));
}

async function deserializeMelody(data) {
  const melody = JSON.parse(await unpack(data));
  if (melody?.version !== 2) throw new Error('Unsupported melody version.');
  return normalizeMelody(melody);
}

// The first draw writes the normalized melody back as v2.
async function migrateLegacyURL(data) {
  const source = await unpack(data);
  return { source, melody: parseABC(source) };
}
