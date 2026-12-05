import { expect, test } from 'bun:test';
import { linkToId, providerOf, scUrl } from './embeds.js';

test('YouTube and YouTube Music links become yt- ids', () => {
  expect(linkToId('https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RD')).toBe('yt-dQw4w9WgXcQ');
  expect(linkToId('https://www.youtube.com/watch?feature=x&v=dQw4w9WgXcQ')).toBe('yt-dQw4w9WgXcQ');
  expect(linkToId('https://youtu.be/dQw4w9WgXcQ?si=abc')).toBe('yt-dQw4w9WgXcQ');
  expect(linkToId('https://youtube.com/shorts/dQw4w9WgXcQ')).toBe('yt-dQw4w9WgXcQ');
  expect(linkToId('https://example.com/watch?v=dQw4w9WgXcQ')).toBe(null);
  expect(linkToId('')).toBe(null);
});

test('SoundCloud links round-trip through the room id', () => {
  const id = linkToId('https://m.soundcloud.com/forss/flickermood?si=1');
  expect(providerOf(id)).toBe('sc');
  expect(scUrl(id)).toBe('https://soundcloud.com/forss/flickermood');
  expect(scUrl(linkToId('https://soundcloud.com/a-b/sets/my_set'))).toBe('https://soundcloud.com/a-b/sets/my_set');
  expect(linkToId('https://soundcloud.com/only-user')).toBe(null);
  expect(linkToId('https://evil.com/soundcloud.com/a/b')).toBe(null);
  expect(scUrl('sc-' + btoa('../x/y'))).toBe(null);
  expect(providerOf('yt-dQw4w9WgXcQ')).toBe('yt');
  expect(providerOf('abcd1234')).toBe(null);
});
