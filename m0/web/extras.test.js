import { expect, test } from 'bun:test';
import * as x from './extras.js';

test('reconnect delay is jittered, floored and capped', () => {
  expect(x.reconnectDelay(0, () => 0)).toBe(250);
  expect(x.reconnectDelay(0, () => 1)).toBe(700);
  expect(x.reconnectDelay(20, () => 1)).toBe(30_000);
  expect(x.reconnectDelay(NaN, () => 1)).toBe(700);
  expect(x.isStale(0, 99_999)).toBe(false);
  expect(x.isStale(1_000, 6_001)).toBe(true);
  expect(x.isStale(1_000, 6_000)).toBe(false);
});

test('queue memory keeps only valid metadata', () => {
  const q = x.cleanQueue([
    { id: 'abcd1234', title: ' Song ', durationMs: 1000.4, size: 9 },
    { id: 'abcd1234', title: 'dupe' },
    { id: 'bad id!', title: 'x' },
    { id: 'efgh5678', title: '' },
  ]);
  expect(q).toEqual([{ id: 'abcd1234', title: 'Song', durationMs: 1000 }]);
  expect(x.cleanQueue('nope')).toEqual([]);
});

test('import validates every section and round-trips an export', () => {
  const store = { version: 1, friends: [], shares: [] };
  const good = JSON.stringify(x.buildExport({ store, library: [{ id: 'abcd1234', title: 'A' }], at: 0 }));
  expect(x.parseImport(good)).toEqual({ ok: true, store, library: [{ id: 'abcd1234', title: 'A', durationMs: 0 }] });
  expect(x.parseImport('{').error).toBe('not a JSON file');
  expect(x.parseImport('[]').error).toBe('not a ListenTogether export');
  expect(x.parseImport('{"app":"commonwave","schema":2}').error).toBe('unsupported export version');
  expect(x.parseImport('{"app":"commonwave","schema":1,"store":{"version":9}}').error).toContain('missing');
  expect(x.parseImport('{"app":"commonwave","schema":1,"store":{"version":1,"friends":{}}}').error).toBe('store section is malformed');
});

test('id lists toggle, dedupe and cap', () => {
  expect(x.toggleId(['a'], 'b')).toEqual(['b', 'a']);
  expect(x.toggleId(['a', 'b'], 'a')).toEqual(['b']);
  expect(x.pushId(['a', 'b'], 'b')).toEqual(['b', 'a']);
  expect(x.pushId(['a', 'b'], 'c', 2)).toEqual(['c', 'a']);
});

test('eq presets are recognised and bands clamped', () => {
  expect(x.clampBands([99, -99, 'x'])).toEqual([12, -12, 0, 0, 0, 0, 0, 0, 0, 0]);
  expect(x.presetFor(x.EQ_PRESETS.voice)).toBe('voice');
  expect(x.presetFor([1])).toBe('custom');
  expect(x.presetFor(undefined)).toBe('flat');
});

test('A–B loop cycles and seeks back at B', () => {
  let loop = x.nextLoop(null, 1_000);
  expect(loop).toEqual({ a: 1_000 });
  expect(x.nextLoop(loop, 1_200)).toEqual({ a: 1_000 });
  loop = x.nextLoop(loop, 5_000);
  expect(loop).toEqual({ a: 1_000, b: 5_000 });
  expect(x.loopSeek(loop, 4_999)).toBe(null);
  expect(x.loopSeek(loop, 5_000)).toBe(1_000);
  expect(x.nextLoop(loop, 6_000)).toBe(null);
});

test('peaks, presence, fade, latency and theme', () => {
  expect(x.peaks([0, 0.5, -1, 0.25], 2)).toEqual([0.5, 1]);
  expect(x.peaks([], 4)).toEqual([]);
  expect(x.presenceLine([])).toBe('Nobody here yet');
  expect(x.presenceLine([
    { status: { output: 'bluetooth', has_track: true, drift_ms: 2 } },
    { anonymous: true, status: { output: 'wired', has_track: false, drift_ms: 90 } },
    {},
  ])).toBe('3 listening · 1 on Bluetooth · 1 missing the file · 1 out of sync · 1 anonymous');
  expect(x.presenceLine([{}])).toBe('1 listening');
  expect(x.fadeGain(10_000)).toBe(1);
  expect(x.fadeGain(2_500)).toBe(0.5);
  expect(x.fadeGain(-1)).toBe(0);
  expect(x.measuredOutputMs({ baseLatency: 0.01, outputLatency: 0.15 })).toBe(160);
  expect(x.measuredOutputMs({ outputLatency: 9 })).toBe(300);
  expect(x.measuredOutputMs({})).toBe(null);
  expect(x.nextTheme('auto')).toBe('light');
  expect(x.nextTheme('dark')).toBe('auto');
  expect(x.nextTheme('nope')).toBe('auto');
});

test('coverage counts only members that reported', () => {
  expect(x.coverage([])).toBe(null);
  expect(x.coverage([{}, { status: { has_track: true } }, { status: { has_track: false } }])).toEqual({ have: 1, total: 2 });
});

test('output timestamp gives the pipeline delay', () => {
  expect(x.pipelineMs(10.2, { contextTime: 10, performanceTime: 1_000 }, 1_050)).toBe(150);
  expect(x.pipelineMs(10, { contextTime: 0, performanceTime: 0 }, 0)).toBe(null);
  expect(x.pipelineMs(99, { contextTime: 1, performanceTime: 0 }, 0)).toBe(300);
});

test('qr svg keeps eyes out of the dot layer', () => {
  const svg = x.qrSvg(21, () => true);
  expect((svg.match(/rx=".34"/g) || []).length).toBe(21 * 21 - 3 * 49);
  expect((svg.match(/fill="#d81e05"/g) || []).length).toBe(3);
});
