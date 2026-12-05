// Room codes, share links and invite text. Pure functions: the browser and `bun test` run
// exactly this code, and the rules mirror `src/rooms.rs` so a typed code cannot disagree
// with what the server accepts.

export const CODE_LENGTH = 6;
// No I, O, 0 or 1: a code may be read aloud or typed from a screen.
export const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function defaultRandom() {
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return buf[0] / 4_294_967_296;
}

/** A fresh code. `fill` is injectable so tests are deterministic. */
export function randomCode(fill = defaultRandom) {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    const value = Math.min(Math.max(fill(), 0), 0.999_999);
    code += ALPHABET[Math.floor(value * ALPHABET.length)];
  }
  return code;
}

/** Accepts `abcd23`, ` ABCD23 `, `ABCD-23`; returns null for anything unusable. */
export function normaliseCode(raw) {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().replace(/[\s-]/g, '').toUpperCase();
  if (code.length !== CODE_LENGTH) return null;
  for (const character of code) {
    if (!ALPHABET.includes(character)) return null;
  }
  return code;
}

/** Reads a code from `/r/CODE` first, then from `?room=CODE`. */
export function roomFromLocation(pathname = '/', search = '') {
  const match = /\/r\/([A-Za-z0-9-]+)\/?$/.exec(pathname || '');
  if (match) {
    const fromPath = normaliseCode(match[1]);
    if (fromPath) return fromPath;
  }
  const params = new URLSearchParams(search || '');
  return normaliseCode(params.get('room') || '');
}

/** The canonical share link for a room. */
export function shareUrl(origin, code) {
  const base = String(origin || '').replace(/\/+$/, '');
  return `${base}/r/${normaliseCode(code) || code}`;
}

/** Text for a native share sheet or a pasted message. */
/** A room code from an Android share (`?url=` / `?text=`) carrying a Commonwave link. */
export function sharedRoom(search) {
  const params = new URLSearchParams(search);
  const hit = `${params.get('url') || ''} ${params.get('text') || ''}`.match(/\/r\/([A-Za-z0-9]{4,12})\b/);
  return hit ? hit[1].toUpperCase() : null;
}

export function inviteMessage(nickname, url, code, lanUrl = null) {
  const who = (nickname || 'Someone').trim() || 'Someone';
  const lan = lanUrl && lanUrl !== url ? ` · on the same Wi-Fi or hotspot: ${lanUrl}` : '';
  return `${who} invited you to listen together on Commonwave: ${url} (room ${code})${lan}`;
}

/** Whether this browser can open a real share sheet. */
export function canNativeShare(navigatorLike = globalThis.navigator) {
  return typeof navigatorLike?.share === 'function';
}

/** Short label for the sharing history. */
export function methodLabel(method) {
  switch (method) {
    case 'qr':
      return 'QR code';
    case 'code':
      return 'Room code';
    case 'native':
      return 'Share sheet';
    case 'link':
      return 'Link';
    default:
      return 'Link';
  }
}
