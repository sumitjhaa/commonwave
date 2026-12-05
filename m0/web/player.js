// Player helpers: what can be decoded, how a file becomes a stable track id, and how the
// transport walks a queue. Pure functions so the browser and `bun test` run the same code.
//
// There is no server-side transcoding: the file stays on the device and is decoded by the
// browser. Any container the browser supports therefore works.

export const AUDIO_EXTENSIONS = [
  'mp3', 'm4a', 'mp4', 'aac', 'wav', 'flac', 'ogg', 'oga', 'opus',
  'webm', 'aif', 'aiff', 'caf', 'weba', 'mka', 'wma', 'mid', 'midi',
];

/** Extensions the browser can usually decode, shown in the file picker. */
export const ACCEPT = 'audio/*,.mp3,.m4a,.aac,.wav,.flac,.ogg,.oga,.opus,.webm,.aif,.aiff,.caf,.mka';

export function extensionOf(name) {
  const match = /\.([a-z0-9]+)$/i.exec(String(name || ''));
  return match ? match[1].toLowerCase() : '';
}

/** A file is a candidate if the picker said audio or the extension is a known one. */
export function isAudioFile(file) {
  if (!file) return false;
  if (typeof file.type === 'string' && file.type.startsWith('audio/')) return true;
  return AUDIO_EXTENSIONS.includes(extensionOf(file.name));
}

/** 65 → "1:05", 3_725_000 → "1:02:05". */
export function formatTime(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0) / 1000);
  const seconds = Math.floor(total % 60);
  const minutes = Math.floor((total / 60) % 60);
  const hours = Math.floor(total / 3600);
  const pad = (value) => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

/**
 * Stable id for a local file: FNV-1a over the name, the first 64 kB and the size. No
 * `crypto.subtle` because that only exists in secure contexts, and a LAN room is plain
 * `http://192.168.x.x`. Same file on two devices therefore gets the same id, which is how a
 * room can say "you need this track" without transferring it.
 */
export function trackId({ name, size, head }) {
  let hash = 0x811c_9dc5;
  const mix = (byte) => {
    hash ^= byte;
    hash = Math.imul(hash, 0x0100_0193);
  };
  const label = String(name || '');
  for (let i = 0; i < label.length; i += 1) {
    mix(label.charCodeAt(i) & 0xff);
    mix((label.charCodeAt(i) >> 8) & 0xff);
  }
  for (const byte of head || []) mix(byte);
  for (let shift = 0; shift < 32; shift += 8) mix((size >> shift) & 0xff);
  return `t${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

/** Reads the head of a File/Blob and returns its room-visible id. */
export async function identify(file) {
  const head = new Uint8Array(await file.slice(0, 65_536).arrayBuffer());
  return trackId({ name: file.name, size: file.size, head });
}

export function clampPosition(ms, duration) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value < 0) return 0;
  if (Number.isFinite(duration) && duration > 0) return Math.min(value, duration);
  return value;
}

/**
 * Next queue position after the current one.
 * `repeat`: 'off' stops at the end, 'all' wraps, 'one' stays. Returns -1 when playback ends.
 */
export function nextIndex(index, count, { repeat = 'all', shuffle = false, random = Math.random } = {}) {
  if (count <= 0) return -1;
  if (count === 1) return repeat === 'off' ? -1 : 0;
  if (repeat === 'one') return index;

  if (shuffle) {
    const pick = Math.floor(Math.min(Math.max(random(), 0), 0.999_999) * (count - 1));
    return pick >= index ? pick + 1 : pick;
  }

  const next = index + 1;
  if (next < count) return next;
  return repeat === 'all' ? 0 : -1;
}

/** Previous position; the mirror of nextIndex without shuffle surprises. */
export function previousIndex(index, count, { repeat = 'all' } = {}) {
  if (count <= 0) return -1;
  if (count === 1) return 0;
  const previous = index - 1;
  if (previous >= 0) return previous;
  return repeat === 'off' ? 0 : count - 1;
}

/** True once the room timeline has reached the end of the track. */
export function trackEnded(positionMs, durationMs, toleranceMs = 10) {
  return durationMs > 0 && Number(positionMs) >= durationMs - toleranceMs;
}

/**
 * What one device does when the track ends. Only the leader acts, so two listeners cannot
 * advance the shared timeline at once; without a queue or repeat there is nothing to advance
 * to, so the room is paused at the end instead of running on silently.
 */
export function endAction({ isLeader, repeat = 'all', hasQueue = false }) {
  if (!isLeader) return 'wait';
  if (hasQueue && repeat !== 'off') return 'advance';
  return 'pause';
}

export function repeatLabel(repeat) {
  return repeat === 'one' ? 'Repeat one' : repeat === 'all' ? 'Repeat all' : 'Repeat off';
}

export function cycleRepeat(repeat) {
  return repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off';
}

/** Move one queue entry to another position without mutating the source array. */
export function moveItem(items, from, to) {
  const copy = [...(items || [])];
  const source = Number(from);
  const target = Number(to);
  if (!Number.isInteger(source) || !Number.isInteger(target)) return copy;
  if (source < 0 || source >= copy.length) return copy;
  if (target < 0 || target >= copy.length || source === target) return copy;
  const [item] = copy.splice(source, 1);
  copy.splice(target, 0, item);
  return copy;
}

/** Reorders a copy of the queue. `key` is `title`, `duration`, or `queue` (no-op). */
export function sortQueue(items, key) {
  const copy = [...(items || [])];
  if (key === 'title') return copy.sort((a, b) => a.title.localeCompare(b.title));
  if (key === 'duration') return copy.sort((a, b) => a.durationMs - b.durationMs);
  return copy;
}

/** Case-insensitive title filter; an empty query returns the original list. */
export function filterQueue(items, query) {
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return [...(items || [])];
  return (items || []).filter((item) => String(item.title || '').toLowerCase().includes(needle));
}

/** Sleep-timer choices, in minutes. 0 means off. */
export const SLEEP_STEPS = [0, 15, 30, 45, 60, 90];

export function nextSleep(minutes) {
  const current = SLEEP_STEPS.includes(Number(minutes)) ? Number(minutes) : 0;
  return SLEEP_STEPS[(SLEEP_STEPS.indexOf(current) + 1) % SLEEP_STEPS.length];
}

export function sleepLabel(minutes) {
  const value = Number(minutes) || 0;
  return value > 0 ? `Sleep ${value} min` : 'Sleep off';
}

/** 1_234_567 → "1.2 MB"; tabular-friendly and unit-suffixed. */
export function formatBytes(bytes) {
  const value = Math.max(0, Number(bytes) || 0);
  if (value < 1_024) return `${Math.round(value)} B`;
  if (value < 1_024 * 1_024) return `${(value / 1_024).toFixed(1)} KB`;
  if (value < 1_024 * 1_024 * 1_024) return `${(value / (1_024 * 1_024)).toFixed(1)} MB`;
  return `${(value / (1_024 * 1_024 * 1_024)).toFixed(2)} GB`;
}

/** Approximate bitrate for a decoded file, useful in the queue meta line. */
export function bitrateKbps(sizeBytes, durationMs) {
  const bytes = Number(sizeBytes) || 0;
  const seconds = (Number(durationMs) || 0) / 1_000;
  if (bytes <= 0 || seconds <= 0) return 0;
  return Math.round((bytes * 8) / seconds / 1_000);
}

/** The one-line technical description shown under the queue row. */
export function trackMeta(track) {
  if (!track) return '';
  const parts = [];
  if (track.format) parts.push(String(track.format).toUpperCase());
  if (track.channels) parts.push(track.channels === 1 ? 'mono' : `${track.channels} ch`);
  if (track.sampleRate) parts.push(`${(track.sampleRate / 1_000).toFixed(1)} kHz`);
  const kbps = bitrateKbps(track.size, track.durationMs);
  if (kbps > 0) parts.push(`${kbps} kbps`);
  if (track.size) parts.push(formatBytes(track.size));
  return parts.join(' · ');
}

/** Total runtime of a queue, in milliseconds. */
export function queueDuration(items) {
  return (items || []).reduce((sum, item) => sum + Math.max(0, Number(item.durationMs) || 0), 0);
}

const ID3_FIELDS = { TIT2: 'title', TPE1: 'artist', TALB: 'album' };
const syncsafe = (b, i) => ((b[i] & 0x7f) << 21) | ((b[i + 1] & 0x7f) << 14) | ((b[i + 2] & 0x7f) << 7) | (b[i + 3] & 0x7f);

const VORBIS_FIELDS = { TITLE: 'title', ARTIST: 'artist', ALBUM: 'album' };
const MP4_FIELDS = { '\u00a9nam': 'title', '\u00a9ART': 'artist', '\u00a9alb': 'album' };
const ascii = (b, i, n) => String.fromCharCode(...b.subarray(i, i + n));
const u32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const utf8 = (b, from, to) => new TextDecoder().decode(b.subarray(from, to)).replace(/\0/g, '').trim().slice(0, 120);

/** A Vorbis comment list ("TITLE=…") starting at `p`: FLAC, Ogg Vorbis and Opus share it. */
function vorbisComments(b, p) {
  const out = {};
  const le = (at) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;
  p += 4 + le(p);
  const count = le(p);
  p += 4;
  for (let n = 0; n < count && p + 4 <= b.length; n++) {
    const size = le(p);
    const [key, ...rest] = utf8(b, p + 4, p + 4 + size).split('=');
    const field = VORBIS_FIELDS[key.toUpperCase()];
    if (field && rest.length) out[field] = rest.join('=').trim().slice(0, 120);
    p += 4 + size;
  }
  return out;
}

/** FLAC: the VORBIS_COMMENT metadata block. */
function flacTags(b) {
  for (let i = 4; i + 4 <= b.length;) {
    if ((b[i] & 0x7f) === 4) return vorbisComments(b, i + 4);
    if (b[i] & 0x80) break;
    i += 4 + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
  }
  return {};
}

/**
 * Ogg Opus / Vorbis: the comment header after `OpusTags` or `\x03vorbis`.
 * shortcut: assumes the comments sit in one Ogg page (true for ordinary tags; huge embedded art may split them).
 */
function oggTags(b) {
  const text = ascii(b, 0, Math.min(b.length, 8_192));
  const opus = text.indexOf('OpusTags');
  if (opus >= 0) return vorbisComments(b, opus + 8);
  const vorbis = text.indexOf('\x03vorbis');
  return vorbis >= 0 ? vorbisComments(b, vorbis + 7) : {};
}

/** MP4/M4A: the iTunes `ilst` atom. Works on the head or the tail of the file. */
function mp4Tags(b) {
  const out = {};
  let at = -1;
  for (let i = 4; i + 4 <= b.length; i++) {
    if (b[i] === 0x69 && ascii(b, i, 4) === 'ilst') { at = i - 4; break; }
  }
  if (at < 0) return out;
  const end = Math.min(b.length, at + u32(b, at));
  for (let i = at + 8; i + 8 <= end;) {
    const size = u32(b, i);
    if (size < 8) break;
    const field = MP4_FIELDS[ascii(b, i + 4, 4)];
    // child `data` atom: size, 'data', 4 bytes type, 4 bytes locale, then UTF-8 text
    if (field && ascii(b, i + 12, 4) === 'data') out[field] = utf8(b, i + 24, Math.min(end, i + size));
    i += size;
  }
  return out;
}

/**
 * Title/artist/album from ID3v2.3/2.4 (MP3), FLAC/Ogg/Opus Vorbis comments or MP4 `ilst` (M4A).
 * Anything else returns {}: tags are a nicety, so a file is never refused because of them.
 */
export function readTags(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (b.length >= 4 && ascii(b, 0, 4) === 'fLaC') return flacTags(b);
  if (b.length >= 4 && ascii(b, 0, 4) === 'OggS') return oggTags(b);
  if (b.length < 10 || b[0] !== 0x49 || b[1] !== 0x44 || b[2] !== 0x33) return mp4Tags(b);
  if (b[3] < 3 || b[3] > 4) return {};
  const v4 = b[3] === 4;
  const end = Math.min(b.length, 10 + syncsafe(b, 6));
  const out = {};
  let i = 10;
  if (b[5] & 0x40) i += v4 ? syncsafe(b, 10) : ((b[10] << 24) | (b[11] << 16) | (b[12] << 8) | b[13]) + 4;
  while (i + 10 <= end) {
    const id = String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const len = v4 ? syncsafe(b, i + 4) : ((b[i + 4] << 24) | (b[i + 5] << 16) | (b[i + 6] << 8) | b[i + 7]) >>> 0;
    const key = ID3_FIELDS[id];
    if (key && len > 1 && i + 10 + len <= end) {
      const enc = b[i + 10];
      const label = enc === 0 ? 'latin1' : enc === 1 ? 'utf-16' : enc === 2 ? 'utf-16be' : 'utf-8';
      const text = new TextDecoder(label).decode(b.subarray(i + 11, i + 10 + len)).replace(/\0/g, '').trim();
      if (text) out[key] = text.slice(0, 120);
    }
    i += 10 + len;
  }
  return out;
}
