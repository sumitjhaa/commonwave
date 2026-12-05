import { describe, expect, test } from 'bun:test';

import {
  readTags,
  bitrateKbps,
  clampPosition,
  cycleRepeat,
  endAction,
  extensionOf,
  filterQueue,
  formatBytes,
  formatTime,
  isAudioFile,
  moveItem,
  nextIndex,
  nextSleep,
  previousIndex,
  queueDuration,
  repeatLabel,
  sleepLabel,
  sortQueue,
  trackEnded,
  trackId,
  trackMeta,
} from './player.js';

describe('formats', () => {
  test('extensions are read case-insensitively', () => {
    expect(extensionOf('Song.MP3')).toBe('mp3');
    expect(extensionOf('no-extension')).toBe('');
    expect(extensionOf('weird.name.flac')).toBe('flac');
  });

  test('audio files are recognised by type or extension', () => {
    expect(isAudioFile({ name: 'a.bin', type: 'audio/mpeg' })).toBe(true);
    expect(isAudioFile({ name: 'a.flac', type: '' })).toBe(true);
    expect(isAudioFile({ name: 'a.ogg', type: '' })).toBe(true);
    expect(isAudioFile({ name: 'cover.jpg', type: 'image/jpeg' })).toBe(false);
    expect(isAudioFile(null)).toBe(false);
  });
});

describe('formatTime', () => {
  test('minutes and hours', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(65_000)).toBe('1:05');
    expect(formatTime(3_725_000)).toBe('1:02:05');
  });

  test('nonsense and negatives clamp to zero', () => {
    expect(formatTime(-5)).toBe('0:00');
    expect(formatTime(Number.NaN)).toBe('0:00');
    expect(formatTime(undefined)).toBe('0:00');
  });
});

describe('trackId', () => {
  const head = new Uint8Array([1, 2, 3, 4]);

  test('is deterministic and shaped like a track id', () => {
    const a = trackId({ name: 'song.mp3', size: 1000, head });
    const b = trackId({ name: 'song.mp3', size: 1000, head });
    expect(a).toBe(b);
    expect(a).toMatch(/^t[0-9a-f]{8}$/);
  });

  test('changes when name, bytes or size change', () => {
    const base = trackId({ name: 'song.mp3', size: 1000, head });
    expect(trackId({ name: 'song2.mp3', size: 1000, head })).not.toBe(base);
    expect(trackId({ name: 'song.mp3', size: 1001, head })).not.toBe(base);
    expect(trackId({ name: 'song.mp3', size: 1000, head: new Uint8Array([9]) })).not.toBe(base);
  });
});

describe('clampPosition', () => {
  test('stays inside the track', () => {
    expect(clampPosition(-100, 10_000)).toBe(0);
    expect(clampPosition(5_000, 10_000)).toBe(5_000);
    expect(clampPosition(99_000, 10_000)).toBe(10_000);
    expect(clampPosition(Number.NaN, 10_000)).toBe(0);
    expect(clampPosition(4, 0)).toBe(4);
  });
});

describe('queue', () => {
  test('repeat off stops at the end, repeat all wraps', () => {
    expect(nextIndex(0, 3, { repeat: 'off' })).toBe(1);
    expect(nextIndex(2, 3, { repeat: 'off' })).toBe(-1);
    expect(nextIndex(2, 3, { repeat: 'all' })).toBe(0);
    expect(nextIndex(1, 1, { repeat: 'off' })).toBe(-1);
    expect(nextIndex(0, 0)).toBe(-1);
  });

  test('repeat one stays on the same track', () => {
    expect(nextIndex(1, 4, { repeat: 'one' })).toBe(1);
  });

  test('shuffle never returns the current track', () => {
    for (const random of [0, 0.25, 0.5, 0.99]) {
      const pick = nextIndex(1, 4, { shuffle: true, random: () => random });
      expect(pick).not.toBe(1);
      expect(pick).toBeGreaterThanOrEqual(0);
      expect(pick).toBeLessThan(4);
    }
  });

  test('previous wraps only when repeat is on', () => {
    expect(previousIndex(2, 3)).toBe(1);
    expect(previousIndex(0, 3)).toBe(2);
    expect(previousIndex(0, 3, { repeat: 'off' })).toBe(0);
    expect(previousIndex(0, 0)).toBe(-1);
  });

  test('repeat cycles and is labelled', () => {
    expect(cycleRepeat('off')).toBe('all');
    expect(cycleRepeat('all')).toBe('one');
    expect(cycleRepeat('one')).toBe('off');
    expect(repeatLabel('one')).toBe('Repeat one');
    expect(repeatLabel('all')).toBe('Repeat all');
    expect(repeatLabel('off')).toBe('Repeat off');
  });
});

describe('end of track', () => {
  test('detects the end with a small tolerance', () => {
    expect(trackEnded(0, 4_000)).toBe(false);
    expect(trackEnded(3_995, 4_000)).toBe(true);
    expect(trackEnded(9_000, 4_000)).toBe(true);
    expect(trackEnded(9_000, 0)).toBe(false);
  });

  test('only the leader acts, and only if there is somewhere to go', () => {
    expect(endAction({ isLeader: false, repeat: 'all', hasQueue: true })).toBe('wait');
    expect(endAction({ isLeader: true, repeat: 'all', hasQueue: true })).toBe('advance');
    expect(endAction({ isLeader: true, repeat: 'one', hasQueue: true })).toBe('advance');
    expect(endAction({ isLeader: true, repeat: 'off', hasQueue: true })).toBe('pause');
    expect(endAction({ isLeader: true, repeat: 'all', hasQueue: false })).toBe('pause');
  });
});

describe('queue editing', () => {
  const items = [
    { title: 'Beta', durationMs: 200 },
    { title: 'alpha', durationMs: 300 },
    { title: 'Gamma', durationMs: 100 },
  ];

  test('moveItem moves without mutating and clamps bad indexes', () => {
    const moved = moveItem(items, 0, 2);
    expect(moved.map((item) => item.title)).toEqual(['alpha', 'Gamma', 'Beta']);
    expect(items[0].title).toBe('Beta');
    expect(moveItem(items, -1, 2)).toEqual(items);
    expect(moveItem(items, 1, 9)).toEqual(items);
    expect(moveItem(items, 1, 1)).toEqual(items);
  });

  test('sortQueue sorts a copy by title or duration', () => {
    expect(sortQueue(items, 'title').map((item) => item.title)).toEqual(['alpha', 'Beta', 'Gamma']);
    expect(sortQueue(items, 'duration').map((item) => item.title)).toEqual(['Gamma', 'Beta', 'alpha']);
    expect(sortQueue(items, 'queue')).toEqual(items);
    expect(items[0].title).toBe('Beta');
  });

  test('filterQueue is case-insensitive and empty keeps everything', () => {
    expect(filterQueue(items, 'a').map((item) => item.title)).toEqual(['Beta', 'alpha', 'Gamma']);
    expect(filterQueue(items, 'AM').map((item) => item.title)).toEqual(['Gamma']);
    expect(filterQueue(items, '  ')).toEqual(items);
  });

  test('queueDuration sums runtime', () => {
    expect(queueDuration(items)).toBe(600);
    expect(queueDuration([])).toBe(0);
  });
});

describe('sleep timer', () => {
  test('cycles through the documented steps and wraps', () => {
    expect(nextSleep(0)).toBe(15);
    expect(nextSleep(15)).toBe(30);
    expect(nextSleep(90)).toBe(0);
    expect(nextSleep(17)).toBe(15);
    expect(sleepLabel(0)).toBe('Sleep off');
    expect(sleepLabel(45)).toBe('Sleep 45 min');
  });
});

describe('file measurements', () => {
  test('bytes and bitrate format predictably', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2_048)).toBe('2.0 KB');
    expect(formatBytes(2_097_152)).toBe('2.0 MB');
    expect(bitrateKbps(320_000, 20_000)).toBe(128);
    expect(bitrateKbps(0, 20_000)).toBe(0);
  });

  test('track meta shows format, channels, rate, bitrate and size', () => {
    const meta = trackMeta({
      format: 'mp3',
      channels: 2,
      sampleRate: 48_000,
      size: 320_000,
      durationMs: 20_000,
    });
    expect(meta).toContain('MP3');
    expect(meta).toContain('2 ch');
    expect(meta).toContain('48.0 kHz');
    expect(meta).toContain('128 kbps');
    expect(trackMeta(null)).toBe('');
  });
});

describe('ID3 tags', () => {
  const frame = (id, text) => {
    const body = [3, ...new TextEncoder().encode(text)];
    return [...id].map((c) => c.charCodeAt(0)).concat([0, 0, 0, body.length, 0, 0], body);
  };
  const tag = (frames, version = 3) => {
    const size = frames.length;
    return new Uint8Array([0x49, 0x44, 0x33, version, 0, 0, 0, 0, (size >> 7) & 0x7f, size & 0x7f, ...frames]);
  };
  test('reads title, artist and album', () => {
    const bytes = tag([...frame('TIT2', 'Nightfall'), ...frame('TPE1', 'Kim'), ...frame('TALB', 'Late')]);
    expect(readTags(bytes)).toEqual({ title: 'Nightfall', artist: 'Kim', album: 'Late' });
  });
  test('reads FLAC Vorbis comments and MP4 ilst atoms', () => {
    const le = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24];
    const enc = (t) => [...new TextEncoder().encode(t)];
    const comments = ['TITLE=Rain', 'artist=Ada'].flatMap((c) => [...le(enc(c).length), ...enc(c)]);
    const vorbis = [...le(1), 0x78, ...le(2), ...comments];
    const flac = new Uint8Array([...enc('fLaC'), 0, 0, 0, 0, 0x84, 0, 0, vorbis.length, ...vorbis]);
    expect(readTags(flac)).toEqual({ title: 'Rain', artist: 'Ada' });
    const ogg = new Uint8Array([...enc('OggS'), 0, 2, ...new Array(20).fill(0), ...enc('OpusTags'), ...vorbis]);
    expect(readTags(ogg)).toEqual({ title: 'Rain', artist: 'Ada' });
    const be = (n) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
    const atom = (type, body) => [...be(8 + body.length), ...[...type].map((c) => c.charCodeAt(0)), ...body];
    const item = (type, text) => atom(type, atom('data', [0, 0, 0, 1, 0, 0, 0, 0, ...enc(text)]));
    const ilst = atom('ilst', [...item('\u00a9nam', 'Tide'), ...item('\u00a9alb', 'Shore')]);
    expect(readTags(new Uint8Array([0, 0, 0, 0, ...ilst]))).toEqual({ title: 'Tide', album: 'Shore' });
  });
  test('ignores files without ID3 and unsupported versions', () => {
    expect(readTags(new Uint8Array([1, 2, 3]))).toEqual({});
    expect(readTags(tag(frame('TIT2', 'x'), 2))).toEqual({});
    expect(readTags(null)).toEqual({});
  });
});
