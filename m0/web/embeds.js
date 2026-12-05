// Streaming services in "remote" mode: every device plays the service's own official embedded
// player; the room shares only a reference and the timeline. No audio passes through us (docs/02).
// Each player is driven over postMessage (the protocol its official JS API wraps), so no
// third-party script runs in this page. Loaded only when a room plays a link.
//
// Supported: YouTube + YouTube Music (IFrame player), SoundCloud (Widget). Spotify and Apple Music
// forbid synchronised playback in their terms, so they are deliberately absent.

const YT = 'https://www.youtube-nocookie.com';
const YT_ORIGINS = [YT, 'https://www.youtube.com'];
const SC = 'https://w.soundcloud.com';

const b64 = (text) => btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (text) => atob(text.replace(/-/g, '+').replace(/_/g, '/'));

/**
 * A link → the room track id: `yt-<video id>` or `sc-<base64url of user/track>`. null if unknown.
 * The id alone is enough to rebuild the player on every device.
 */
export function linkToId(text) {
  const raw = String(text ?? '').trim();
  const yt = raw.match(/(?:youtu\.be\/|[?&]v=|\/embed\/|\/shorts\/|\/live\/)([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/);
  if (/youtu\.?be/.test(raw) && yt) return `yt-${yt[1]}`;
  const sc = raw.match(/^https?:\/\/(?:www\.|m\.)?soundcloud\.com\/([A-Za-z0-9_-]{1,40}\/(?:sets\/)?[A-Za-z0-9_-]{1,60})\/?(?:[?#].*)?$/);
  return sc ? `sc-${b64(sc[1])}` : null;
}

/** 'yt' | 'sc' | null for a room track id. */
export const providerOf = (id) => (/^yt-[A-Za-z0-9_-]{11}$/.test(id || '') ? 'yt' : /^sc-[A-Za-z0-9_-]+$/.test(id || '') ? 'sc' : null);

/** The SoundCloud page URL inside an `sc-` id, re-validated after decoding. */
export function scUrl(id) {
  try {
    const path = unb64(id.slice(3));
    return /^[A-Za-z0-9_-]{1,40}\/(?:sets\/)?[A-Za-z0-9_-]{1,60}$/.test(path) ? `https://soundcloud.com/${path}` : null;
  } catch {
    return null;
  }
}

export function createEmbed(host, onInfo) {
  let frame = null;
  let current = null;
  let kind = null;
  let info = {};
  let heard = false;

  const reset = () => { info = { time: 0, at: 0, playing: false, duration: 0, title: '' }; };
  const report = (patch) => {
    if (Number.isFinite(patch.time)) patch.at = performance.now();
    info = { ...info, ...patch };
    onInfo(info);
  };
  const post = (message) => frame?.contentWindow?.postMessage(JSON.stringify(message), kind === 'yt' ? YT : SC);
  const ytCommand = (func, args = []) => post({ event: 'command', func, args });
  const scCommand = (method, value) => post(value === undefined ? { method } : { method, value });

  window.addEventListener('message', (event) => {
    if (event.source !== frame?.contentWindow) return;
    if (!(kind === 'yt' ? YT_ORIGINS.includes(event.origin) : event.origin === SC)) return;
    heard = true;
    let data;
    try {
      data = JSON.parse(event.data);
    } catch {
      return;
    }
    if (kind === 'yt') {
      const d = data?.info;
      if (!d || typeof d !== 'object') return;
      const patch = {};
      if (Number.isFinite(d.currentTime)) patch.time = d.currentTime;
      if (Number.isFinite(d.playerState)) patch.playing = d.playerState === 1;
      if (d.duration > 0) patch.duration = d.duration;
      if (typeof d.videoData?.title === 'string') patch.title = d.videoData.title.slice(0, 120);
      report(patch);
    } else if (data?.method === 'ready') {
      for (const name of ['playProgress', 'play', 'pause', 'finish']) scCommand('addEventListener', name);
      scCommand('getDuration');
      scCommand('getCurrentSound');
    } else if (data?.method === 'getDuration' && data.value > 0) {
      report({ duration: data.value / 1000 });
    } else if (data?.method === 'getCurrentSound' && typeof data.value?.title === 'string') {
      const by = data.value.user?.username;
      report({ title: `${by ? `${by} — ` : ''}${data.value.title}`.slice(0, 120) });
    } else if (['play', 'playProgress', 'pause', 'finish'].includes(data?.method)) {
      const patch = { playing: data.method === 'play' || data.method === 'playProgress' ? true : false };
      if (Number.isFinite(data.value?.currentPosition)) patch.time = data.value.currentPosition / 1000;
      report(patch);
    }
  });

  return {
    load(id) {
      if (id === current) return;
      const provider = providerOf(id);
      const src = provider === 'yt'
        ? `${YT}/embed/${id.slice(3)}?enablejsapi=1&playsinline=1&rel=0&origin=${encodeURIComponent(location.origin)}`
        : provider === 'sc' && scUrl(id)
          ? `${SC}/player/?url=${encodeURIComponent(scUrl(id))}&auto_play=false&visual=true&show_comments=false`
          : null;
      if (!src) return;
      current = id;
      kind = provider;
      reset();
      frame?.remove();
      frame = document.createElement('iframe');
      frame.title = provider === 'yt' ? 'YouTube player' : 'SoundCloud player';
      frame.allow = 'autoplay; encrypted-media; picture-in-picture';
      // Both refuse to play without knowing the embedding site (YouTube error 153); the page
      // sends no referrer, so share only our origin with this one frame.
      frame.referrerPolicy = 'strict-origin-when-cross-origin';
      frame.src = src;
      host.dataset.kind = provider;
      host.replaceChildren(frame);
      if (provider === 'yt') {
        // YouTube ignores the subscribe request until its player is ready: repeat until it answers.
        heard = false;
        let tries = 0;
        const hello = setInterval(() => {
          if (heard || ++tries > 40) clearInterval(hello);
          else post({ event: 'listening', id: 1, channel: 'widget' });
        }, 250);
      }
    },
    play: () => (kind === 'yt' ? ytCommand('playVideo') : scCommand('play')),
    pause: () => (kind === 'yt' ? ytCommand('pauseVideo') : scCommand('pause')),
    seek: (seconds) => (kind === 'yt' ? ytCommand('seekTo', [Math.max(0, seconds), true]) : scCommand('seekTo', Math.max(0, seconds) * 1000)),
    /** Seconds into the media now, extrapolated from the last report while playing. */
    time: () => info.time + (info.playing && info.at ? (performance.now() - info.at) / 1000 : 0),
    playing: () => info.playing,
  };
}
