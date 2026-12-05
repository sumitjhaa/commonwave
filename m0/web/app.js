// ListenTogether M0 client: a room-synchronised player.
//
// Timing maths lives in sync.js, track/queue logic in player.js, local data in store.js,
// calibration in calibrate.js, and link/QR helpers in share.js. This file only wires them to
// the DOM and the socket.
//
// Design rule: the screen shows one player. The other seven tabs are one job each, so a
// listener can press play without reading a control panel.

import {
  ClockSync,
  OUTPUT_PRESETS,
  driftCorrection,
  positionAt,
  resolveLatency,
  schedulingTarget,
} from '/sync.js';
import {
  STORAGE_KEY,
  addFriend,
  clearSessions,
  clearShares,
  finishLatestSession,
  friendsWithPresence,
  load,
  localBytes,
  recordSession,
  recordShare,
  rememberDevice,
  rememberRoom,
  removeFriend,
  save,
  setCalibration,
  setEqualizer,
  setOutput,
  setPrefs,
  setSettings,
  shareStats,
} from '/store.js';
import {
  canNativeShare,
  inviteMessage,
  sharedRoom,
  methodLabel,
  normaliseCode,
  randomCode,
  roomFromLocation,
  shareUrl,
} from '/share.js';
import {
  ACCEPT,
  clampPosition,
  cycleRepeat,
  endAction,
  extensionOf,
  filterQueue,
  formatBytes,
  formatTime,
  identify,
  isAudioFile,
  readTags,
  moveItem,
  nextIndex,
  nextSleep,
  previousIndex,
  queueDuration,
  repeatLabel,
  sleepLabel,
  sortQueue,
  trackEnded,
  trackMeta,
} from '/player.js';
import { calibrationLabel, expectedTaps, tapOffset } from '/calibrate.js';
import { TABS, normaliseTab, stepTab, subOf } from '/tabs.js';
import {
  EQ_FREQUENCIES, EQ_PRESETS, buildExport, clampBands, cleanQueue, fadeGain, isStale, loopSeek,
  measuredOutputMs, nextLoop, nextTheme, parseImport, peaks, presenceLine, presetFor, pushId,
  reconnectDelay, toggleId, coverage, pipelineMs, qrSvg,
} from '/extras.js';
import { initPalette, initSubtabs, showSub, subFor } from '/ui.js';

const $ = (id) => document.getElementById(id);
const SEEK_STEP_MS = 10_000;
const FINE_SEEK_MS = 5_000;
const REACTIONS = { applause: 'Applause', fire: 'Fire', love: 'Love', laugh: 'Laugh', party: 'Party', yes: 'Yes' };

// ---------------------------------------------------------------- local state

function safeStorage() {
  try {
    const probe = '__commonwave__';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return localStorage;
  } catch {
    return null;
  }
}

function safeSession() {
  try {
    const probe = '__commonwave__';
    sessionStorage.setItem(probe, '1');
    sessionStorage.removeItem(probe);
    return sessionStorage;
  } catch {
    return null;
  }
}

const storage = safeStorage();
const session = safeSession();
const ANON_KEY = 'commonwave.anon';
const SINK_KEY = 'commonwave.sink';
let store = load(storage);
if (!store.device) store = rememberDevice(store);
if (!store.output) store = setOutput(store, {});
// Write once on boot so a state repaired by `load` (new fields, old file) is persisted.
save(storage, store);

// An Android share of a room link lands here as ?text=/?url= (manifest share_target).
const sharedCode = sharedRoom(location.search);
let code = sharedCode || roomFromLocation(location.pathname, location.search);
if (!code || sharedCode) {
  code ||= randomCode();
  window.history.replaceState(null, '', `/r/${code}`);
}

const clock = new ClockSync();
let socket = null;
let socketClosed = false;
let connectionSeq = 0;
let reconnectAttempts = 0;
let members = [];
let state = null;
let myMemberId = null;

// Anonymous mode survives reloads within this tab, so a reload can never quietly restore the
// named identity. It lives in sessionStorage, never in the exported local state.
let anonymous = session?.getItem(ANON_KEY) === '1';
let sessionStartedAt = null;
let lastMediaUpdate = 0;

let lanOrigin = null;
let preferLan = false;
let lastNetwork = null;
let lastSelfCheck = [];

// ---------------------------------------------------------------- player state

/** Files this device has opened, in order. The room owns the current track, not the queue. */
let library = cleanQueue(store.queue);
/** id → decoded AudioBuffer. Decoding proves the file plays before it joins the queue. */
const buffers = new Map();
let ctx = null;
let gain = null;
let eqNodes = [];
let fader = null;
let policy = { locked: false, listen_only: false };
let lastPong = 0;
let reconnectTimer = null;
let abLoop = null;
let lastLoopSeek = 0;
let lastDrift = 0;
let lastStatus = '';
let waveId = null;
let reactTimer = null;
let roomQueue = [];
let yt = null;
let ytInfoSent = '';
const isYt = (track) => /^(yt|sc)-/.test(track?.id || ''); // a streaming embed, not a local file
const fileStore = new Map(); // id → File (a reference, not a copy), for sending to the room
let transfer = null;
let sourceGain = null;
let handedOver = -1; // revision whose track we already handed over (gapless)
let liveLatency = null; // getOutputTimestamp reading, for the Auto output preset
let lastRoom = null;
const meterSamples = [];
let lastMeterAt = 0;
const THEME_NAMES = { auto: 'System', light: 'Light', dark: 'Dark' };
/** A short tick on phones that support it; silently nothing elsewhere. */
const buzz = () => navigator.vibrate?.(12);
const osReduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
let monoNode = null;
let source = null;
let anchor = null;
let lastCtx = null;
let lastCorrection = 'none';
let audioReady = false;
let dragging = false;
let miniDragging = false;
let endedHandled = false;
let activeTab = 'player';
let queueFilter = '';
let sleepUntil = 0;
let sleepTimer = null;
let wakeLock = null;
let calibrationRun = null;

function settings() {
  return store.settings || { volume: 100, repeat: 'all', shuffle: false };
}

function prefs() {
  return store.prefs || {
    sleepMinutes: 0,
    mono: false,
    reduceMotion: false,
    mediaSession: true,
    wakeLock: false,
  };
}

function equalizer() {
  return store.equalizer?.bands || clampBands();
}

function isHost() {
  return Boolean(members.find((member) => member.member_id === myMemberId)?.host);
}

/** Listen-only rooms: only the host's transport works. The server enforces it too. */
function controlsLocked() {
  return policy.listen_only && !isHost();
}

function roomTrack() {
  return state?.track || null;
}

function localTrack() {
  const track = roomTrack();
  return track ? library.find((entry) => entry.id === track.id) || null : null;
}

// ---------------------------------------------------------------- helpers

function log(message, isError = false) {
  const host = $('log');
  if (!host) return;
  const line = document.createElement('div');
  if (isError) line.className = 'err';
  const stamp = new Date().toISOString().slice(11, 19);
  line.textContent = `${stamp}  ${message}`;
  host.prepend(line);
  while (host.childElementCount > 80) host.lastElementChild.remove();
}

function netLog(message) {
  const host = $('net-log');
  if (!host) return;
  const line = document.createElement('div');
  const stamp = new Date().toISOString().slice(11, 19);
  line.textContent = `${stamp}  ${message}`;
  host.prepend(line);
  while (host.childElementCount > 40) host.lastElementChild.remove();
}

let toastTimer = null;
let toastUndo = null;
/** With `undo`, the toast stays 5 s and a click (or U) reverts the action. */
function toast(message, undo = null) {
  const el = $('toast');
  toastUndo = undo;
  el.textContent = undo ? `${message} · Undo` : message;
  el.classList.toggle('action', Boolean(undo));
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('show');
    toastUndo = null;
  }, undo ? 5_000 : 1_900);
}

function runUndo() {
  const undo = toastUndo;
  if (!undo) return;
  toastUndo = null;
  undo();
  toast('Restored');
}

function setMetric(id, text, tone = '') {
  const el = $(id);
  if (!el) return;
  el.textContent = text;
  if (tone) el.dataset.tone = tone;
  else delete el.dataset.tone;
}

function setConnection(kind, label) {
  $('conn').textContent = label;
  $('conn-dot').dataset.state = kind;
  const net = $('net-state');
  if (net) net.textContent = label;
}

function timeAgo(timestamp, now = Date.now()) {
  if (!timestamp) return 'just now';
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h`;
  return `${Math.round(hours / 24)} d`;
}

function linkModeLabel() {
  if (preferLan && lanOrigin) return 'Network';
  const host = location.hostname;
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return 'Loopback';
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return 'Local network';
  return 'Internet';
}

function effectiveOrigin() {
  return preferLan && lanOrigin ? lanOrigin : location.origin;
}

function currentUrl() {
  return shareUrl(effectiveOrigin(), code);
}

async function copyText(text, message) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.append(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
    toast(message);
    return true;
  } catch {
    toast('Copy blocked by the browser — select the link');
    return false;
  }
}

function send(message) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function downloadText(filename, text, type = 'application/json') {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

// ---------------------------------------------------------------- sharing

let qrModule = null;

async function renderQr() {
  const host = $('qr');
  try {
    if (!qrModule) qrModule = (await import('/vendor/qrcode.mjs')).default;
    const qr = qrModule(0, 'Q');
    qr.addData(currentUrl());
    qr.make();
    host.innerHTML = qrSvg(qr.getModuleCount(), (r, c) => qr.isDark(r, c));
  } catch {
    host.textContent = 'QR unavailable';
  }
}

let qrScheduled = false;

/** The encoder is ~52 kB and only needed for an invite: keep it off the critical path. */
function scheduleQr() {
  if (qrScheduled) {
    renderQr();
    return;
  }
  qrScheduled = true;
  if ('requestIdleCallback' in window) {
    window.requestIdleCallback(() => renderQr(), { timeout: 1_200 });
  } else {
    setTimeout(() => renderQr(), 250);
  }
}

function renderShare() {
  $('share-link').value = currentUrl();
  $('copy-code').textContent = code;
  $('link-mode').textContent = linkModeLabel();
  $('net-mode').textContent = linkModeLabel();
  $('lan-switch').textContent = preferLan ? 'Use loopback address' : 'Use network address';
  scheduleQr();
}

async function discoverLan() {
  const host = location.hostname;
  const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  $('link-mode').textContent = linkModeLabel();
  if (!loopback) return;
  try {
    const response = await fetch('/api/network', { cache: 'no-store' });
    const data = await response.json();
    const address = (data.addresses || [])[0];
    if (address) {
      lanOrigin = `http://${address}:${location.port || '80'}`;
      $('lan-note').hidden = false;
      $('lan-current').textContent = 'localhost';
      $('link-mode').textContent = linkModeLabel();
      $('net-lan').textContent = lanOrigin;
      log(`network address available: ${lanOrigin}`);
      netLog(`LAN address ${lanOrigin}`);
    }
  } catch {
    // Offline or an old server: loopback is still a valid local session.
  }
}

function rememberThisRoom() {
  if (anonymous) return;
  store = save(storage, rememberRoom(store, { code, at: Date.now() }));
  renderRooms();
}

function noteShare(method) {
  if (anonymous) return;
  store = save(storage, recordShare(store, { room: code, method, at: Date.now() }));
  renderHistory();
  renderCache();
}

function renderHistory() {
  const list = $('history');
  const stats = shareStats(store);
  list.textContent = '';

  if (stats.total === 0) {
    $('history-summary').textContent = anonymous
      ? 'Anonymous mode: new shares are not recorded.'
      : 'Nothing shared yet.';
    return;
  }
  const parts = Object.entries(stats.byMethod).map(([method, count]) => `${count} ${methodLabel(method).toLowerCase()}`);
  $('history-summary').textContent = `${stats.total} total · ${parts.join(' · ')}`;

  for (const share of store.shares.slice(0, 8)) {
    const row = document.createElement('li');
    const main = document.createElement('div');
    main.className = 'row-main';
    const title = document.createElement('div');
    title.className = 'row-title';
    title.textContent = `${methodLabel(share.method)} · ${share.room}`;
    const sub = document.createElement('div');
    sub.className = 'row-sub';
    sub.textContent = timeAgo(share.at);
    main.append(title, sub);

    const open = document.createElement('button');
    open.className = 'row-action';
    open.textContent = 'Open';
    open.addEventListener('click', () => {
      window.location.href = `/r/${share.room}`;
    });

    row.append(main, open);
    list.append(row);
  }
}

function renderRooms() {
  const list = $('rooms');
  list.textContent = '';
  if (store.rooms.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = anonymous
      ? 'Anonymous mode: rooms are not recorded.'
      : 'Rooms you join appear here.';
    list.append(empty);
    return;
  }
  for (const room of store.rooms) {
    const row = document.createElement('li');
    const main = document.createElement('div');
    main.className = 'row-main';
    const title = document.createElement('div');
    title.className = 'row-title num';
    title.textContent = room.code;
    const sub = document.createElement('div');
    sub.className = 'row-sub';
    sub.textContent = room.code === code ? 'current' : timeAgo(room.at);
    main.append(title, sub);

    if (room.code === code) {
      row.append(main);
    } else {
      const open = document.createElement('button');
      open.className = 'row-action';
      open.textContent = 'Join';
      open.addEventListener('click', () => {
        window.location.href = `/r/${room.code}`;
      });
      row.append(main, open);
    }
    list.append(row);
  }
}

// ---------------------------------------------------------------- audio graph

function ensureAudio() {
  if (!ctx) {
    // iPhone: web audio is muted by the silent switch unless the page asks for media playback.
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
    ctx = new (window.AudioContext || window.webkitAudioContext)();

    eqNodes = EQ_FREQUENCIES.map((frequency, index) => {
      const filter = ctx.createBiquadFilter();
      filter.type = index === 0 ? 'lowshelf' : index === EQ_FREQUENCIES.length - 1 ? 'highshelf' : 'peaking';
      filter.frequency.value = frequency;
      filter.Q.value = 1.4;
      return filter;
    });
    monoNode = ctx.createGain();
    gain = ctx.createGain();
    fader = ctx.createGain(); // sleep fade only, so it never fights the volume slider
    // A brick-wall limiter keeps EQ boosts from clipping; below -1 dBFS it does nothing.
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -1;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.1;

    eqNodes.reduce((a, b) => a.connect(b)).connect(monoNode).connect(gain).connect(fader).connect(limiter).connect(ctx.destination);
    applyEq();
    applyMono();

    // Browsers start the context suspended until a gesture arrives. Resume is async, so react
    // to the state change instead of trusting the state read on the next line.
    ctx.addEventListener('statechange', () => {
      audioReady = ctx.state === 'running';
      $('audio-hint').hidden = audioReady;
      if (audioReady && state?.playback.status === 'playing') schedule(state);
      renderDeviceInfo();
    });
    const output = typeof ctx.outputLatency === 'number' ? ctx.outputLatency * 1000 : 0;
    log(`audio ${ctx.sampleRate} Hz · base ${(ctx.baseLatency * 1000).toFixed(1)} ms · reported output ${output.toFixed(0)} ms`);
    renderDeviceInfo();
    applySink();
  }
  if (ctx.state !== 'running') {
    ctx.resume();
    // iOS only unlocks output once a sound starts inside the tap: play one silent frame.
    const blip = ctx.createBufferSource();
    blip.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
    blip.connect(ctx.destination);
    blip.start();
  }
  audioReady = ctx.state === 'running';
  $('audio-hint').hidden = audioReady;
  applyVolume();
  return ctx;
}

function applyVolume() {
  const { volume } = settings();
  const muted = $('mute').getAttribute('aria-pressed') === 'true';
  if (gain) gain.gain.value = muted ? 0 : Math.min(1, Math.max(0, volume / 100));
  $('mute').title = muted ? 'Unmute' : 'Mute';
  $('mute').setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
  $('volume-value').textContent = muted ? '0' : String(volume);
}

function applyEq() {
  if (!ctx) return;
  const bands = equalizer();
  eqNodes.forEach((filter, index) => {
    filter.gain.value = bands[index];
  });
}

function applyMono() {
  if (!monoNode) return;
  if (prefs().mono) {
    monoNode.channelCount = 1;
    monoNode.channelCountMode = 'explicit';
    monoNode.channelInterpretation = 'speakers';
  } else {
    monoNode.channelCountMode = 'max';
    monoNode.channelInterpretation = 'speakers';
  }
}

function latencyMs() {
  const preset = store.output?.preset;
  return resolveLatency(preset, preset === 'auto' ? liveLatency ?? measuredOutputMs(ctx || {}) ?? 0 : store.output?.customMs);
}

// ---------------------------------------------------------------- output devices

function storedSink() {
  try {
    return storage?.getItem(SINK_KEY) || '';
  } catch {
    return '';
  }
}

function rememberSink(deviceId) {
  try {
    if (deviceId) storage?.setItem(SINK_KEY, deviceId);
    else storage?.removeItem(SINK_KEY);
  } catch {
    // Private mode: the selection lasts for this page.
  }
}

function sinkSupported() {
  if (!window.isSecureContext) return false;
  if (typeof ctx?.setSinkId === 'function') return true;
  const proto = window.AudioContext?.prototype || window.webkitAudioContext?.prototype;
  return typeof proto?.setSinkId === 'function';
}

async function applySink(deviceId = storedSink()) {
  if (!ctx || !sinkSupported()) return false;
  try {
    await ctx.setSinkId(deviceId || '');
    log(`audio output set to ${deviceId || 'system default'}`);
    return true;
  } catch (error) {
    log(`audio output refused: ${error?.message || 'not permitted'}`, true);
    if (error?.name === 'NotFoundError') rememberSink('');
    return false;
  }
}

function renderSinks(outputs = []) {
  const select = $('sink-select');
  const current = storedSink();
  select.textContent = '';
  const fallback = document.createElement('option');
  fallback.value = '';
  fallback.textContent = 'System default';
  select.append(fallback);

  for (const device of outputs) {
    const option = document.createElement('option');
    option.value = device.deviceId;
    option.textContent = device.label || `Output ${outputs.indexOf(device) + 1}`;
    select.append(option);
  }
  select.value = outputs.some((device) => device.deviceId === current) ? current : '';
  select.disabled = !sinkSupported();

  const bluetooth = outputs.find((device) => /bluetooth|airpods|buds|beats|headset|wireless/i.test(device.label));
  if (!sinkSupported()) {
    $('sink-hint').textContent = 'This browser keeps audio on the system output. Choose the headphones in the operating system, then set the matching output delay above.';
  } else if (bluetooth && (store.output?.preset || 'wired') === 'wired') {
    $('sink-hint').textContent = `“${bluetooth.label}” looks wireless. Set the output delay to Bluetooth (150 ms) so the room hears it on time.`;
  } else if (outputs.length === 0) {
    $('sink-hint').textContent = 'No named outputs yet. Press Find devices; the browser may ask for microphone permission only to reveal hardware names. Audio is never recorded or sent.';
  } else {
    $('sink-hint').textContent = 'Output is local to this device. Choosing one never changes the room timeline.';
  }
}

async function listOutputs({ requestNames = false } = {}) {
  if (!window.isSecureContext) {
    renderSinks([]);
    $('sink-hint').textContent = 'Device selection needs HTTPS or localhost. On a LAN address, choose the output in the operating system and set its delay above.';
    return [];
  }
  const media = navigator.mediaDevices;
  if (!media?.enumerateDevices) {
    renderSinks([]);
    return [];
  }
  try {
    if (requestNames && typeof media.getUserMedia === 'function') {
      const stream = await media.getUserMedia({ audio: true });
      for (const track of stream.getTracks()) track.stop();
    }
    const devices = await media.enumerateDevices();
    const outputs = devices.filter((device) => device.kind === 'audiooutput');
    renderSinks(outputs);
    return outputs;
  } catch (error) {
    $('sink-hint').textContent = `Device names were blocked (${error?.name || 'not allowed'}). The system output still works; set its delay above.`;
    return [];
  }
}

function stopSource() {
  if (source) {
    try {
      source.stop();
    } catch {
      // already stopped
    }
    source.disconnect();
    source = null;
  }
  sourceGain?.disconnect();
  sourceGain = null;
  anchor = null;
  lastCtx = null;
}

/** Starts the decoded local file so that it leaves the speaker on the room timeline. */
function schedule(next = state) {
  if (!next || !ctx || !audioReady) return;
  const track = next.track;
  const buffer = track ? buffers.get(track.id) : null;

  if (!track || !buffer || next.playback.status !== 'playing') {
    stopSource();
    setMetric('drift', '—');
    setMetric('corr', 'none');
    if (next.playback.status !== 'playing') $('rate').textContent = '1.00×';
    return;
  }

  const target = schedulingTarget({
    startedAtMs: next.playback.started_at_ms,
    serverNowMs: clock.serverNow(Number($('skew').value)),
    positionMs: next.playback.position_ms,
    latencyMs: latencyMs(),
  });

  const durationMs = buffer.duration * 1000;
  const offsetMs = target.positionAtStartMs;
  if (offsetMs >= durationMs) {
    stopSource();
    return;
  }

  const when = ctx.currentTime + target.startInMs / 1000;
  const fade = next.playback.position_ms === 0 ? settingsFade() : 0;
  if (source && target.startInMs > 0 && next.playback.position_ms === 0) {
    // Gapless hand-over: the old track plays on until the new one starts, fading out if set.
    const [old, oldGain] = [source, sourceGain];
    oldGain.gain.setValueAtTime(1, when);
    oldGain.gain.linearRampToValueAtTime(0, when + fade + 0.02);
    try {
      old.stop(when + fade + 0.03);
    } catch {
      // already stopped
    }
    old.onended = () => {
      old.disconnect();
      oldGain.disconnect();
    };
    source = null;
    sourceGain = null;
    anchor = null;
    lastCtx = null;
  } else {
    stopSource();
  }
  source = ctx.createBufferSource();
  source.buffer = buffer;
  source.loop = false;
  source.playbackRate.value = 1;
  sourceGain = ctx.createGain();
  sourceGain.gain.setValueAtTime(fade ? 0 : 1, when);
  if (fade) sourceGain.gain.linearRampToValueAtTime(1, when + fade);
  source.connect(sourceGain).connect(eqNodes[0] || gain || ctx.destination);
  source.start(when, offsetMs / 1000);

  anchor = { startCtx: when, basePos: offsetMs, progress: 0, rate: 1, durationMs };
  endedHandled = false;
  lastCtx = null;
  $('audio-hint').hidden = true;
  log(`“${track.title}” scheduled +${target.startInMs.toFixed(0)} ms at ${formatTime(offsetMs)} (output ${latencyMs()} ms)`);
}

// ---------------------------------------------------------------- transport

function durationMs() {
  const track = roomTrack();
  if (localTrack()) return Math.round(anchor?.durationMs || localTrack().durationMs);
  return Math.max(0, Math.round(track?.duration_ms || 0));
}

function currentPosition() {
  if (!state) return 0;
  return Math.max(0, positionAt(state, clock.serverNow(Number($('skew').value))));
}

function seekTo(ms) {
  if (!roomTrack()) return;
  const target = Math.round(clampPosition(ms, durationMs()));
  send({ type: 'seek', position_ms: target });
  applyPosition(target);
}

function togglePlay() {
  if (!state) return;
  ensureAudio();
  if (state.playback.status === 'playing') {
    send({ type: 'pause' });
    return;
  }
  // Pressing play after the end should start the track again, not seek to its last millisecond.
  const duration = durationMs();
  if (duration > 0 && currentPosition() >= duration - 50) {
    send({ type: 'seek', position_ms: 0 });
  }
  send({ type: 'play' });
}

function stopPlayback() {
  stopSource();
  send({ type: 'pause' });
  send({ type: 'seek', position_ms: 0 });
  applyPosition(0);
  renderTrack();
  toast('Stopped');
}

const settingsFade = () => prefs().crossfade || 0;

/** The most-voted room-queue track this device has, if any. */
function sharedNext() {
  for (const item of roomQueue) {
    const track = library.find((entry) => entry.id === item.id);
    if (track && track.id !== roomTrack()?.id) return track;
  }
  return null;
}

/** What plays after the current track: the room queue first, then the local queue. */
function upcoming() {
  const shared = sharedNext();
  if (shared) return shared;
  if (endAction({ isLeader: true, repeat: settings().repeat, hasQueue: library.length > 0 }) !== 'advance') return null;
  const current = library.findIndex((entry) => entry.id === roomTrack()?.id);
  const { repeat, shuffle } = settings();
  const index = nextIndex(current, library.length, { repeat, shuffle });
  return index < 0 ? null : library[index];
}

function renderRoomQueue() {
  const list = $('room-queue');
  $('room-queue-count').textContent = `${roomQueue.length} track${roomQueue.length === 1 ? '' : 's'}`;
  list.textContent = '';
  if (!roomQueue.length) {
    const row = document.createElement('li');
    row.className = 'empty';
    row.textContent = 'Nothing suggested yet.';
    const go = document.createElement('button');
    go.className = 'row-action';
    go.textContent = 'Suggest from your queue';
    go.addEventListener('click', () => setTab('library/queue'));
    row.append(go);
    list.append(row);
  }
  roomQueue.forEach((item, index) => {
    const row = document.createElement('li');
    const have = library.some((entry) => entry.id === item.id);
    row.innerHTML = `<span class="num">${String(index + 1).padStart(2, '0')}</span><span class="grow">${escapeHtml(item.title)}${have ? '' : ' <span class="label">· not on this device</span>'}</span><span class="num">${item.votes} vote${item.votes === 1 ? '' : 's'}</span>`;
    const vote = document.createElement('button');
    vote.className = 'row-action';
    vote.textContent = 'Vote';
    vote.setAttribute('aria-label', `Vote for ${item.title}`);
    vote.addEventListener('click', () => {
      buzz();
      send({ type: 'queue_vote', id: item.id });
    });
    row.append(vote);
    if (isHost()) {
      const drop = document.createElement('button');
      drop.className = 'row-action';
      drop.textContent = 'Remove';
      drop.addEventListener('click', () => send({ type: 'queue_remove', id: item.id }));
      row.append(drop);
    }
    list.append(row);
  });
  renderQueueNext();
}

/** A member who reports having the room's file, other than me. */
const fileHolder = () => members.find((m) => m.member_id !== myMemberId && m.status?.has_track);

async function getTransfer() {
  if (!transfer) {
    const { createTransfer } = await import('/transfer.js');
    transfer = createTransfer({
      send: (to, data) => send({ type: 'signal', to, data }),
      getFile: (id) => fileStore.get(id),
      allow: async (from, file) => {
        const who = members.find((m) => m.member_id === from);
        return window.confirm(`${who?.anonymous ? 'Someone' : who?.nickname || 'Someone'} in the room asks for “${file.name}”. Send it directly to their device?`);
      },
      onFile: (file) => {
        $('transfer-status').textContent = `Received ${file.name}`;
        addFiles([file]);
      },
      status: (text) => { $('transfer-status').textContent = text; },
    });
  }
  return transfer;
}

/** Keeps this device's YouTube embed on the room timeline; hides it for local files. */
async function syncYt() {
  const track = roomTrack();
  const on = isYt(track);
  $('yt-box').hidden = !on;
  $('yt-note').hidden = !on;
  if (!on) {
    yt?.pause();
    return;
  }
  if (!yt) {
    const { createEmbed } = await import('/embeds.js');
    yt = createEmbed($('yt-box'), (info) => {
      // The leader fills in the real title and length once YouTube reports them.
      const room = roomTrack();
      const key = `${room?.id}|${info.title}|${Math.round(info.duration)}`;
      if (isYt(room) && isLeader() && info.duration > 0 && info.title && key !== ytInfoSent && (room.duration_ms === 0 || room.title === 'Streaming')) {
        ytInfoSent = key;
        send({ type: 'load_track', id: room.id, title: info.title, duration_ms: Math.round(info.duration * 1000) });
      }
    });
  }
  yt.load(track.id);
  const target = currentPosition() / 1000;
  if (state.playback.status !== 'playing') {
    yt.pause();
    if (Math.abs(yt.time() - target) > 1) yt.seek(target);
    return;
  }
  if (!yt.playing()) yt.play();
  // Embeds cannot nudge their rate, so correct by seeking, a little ahead to cover the seek itself.
  if (Math.abs(yt.time() - target) > 0.45) yt.seek(target + 0.2);
}

function playTrack(track) {
  if (!track) return;
  if (controlsLocked()) {
    toast('Listen-only room: the host controls playback');
    return;
  }
  ensureAudio();
  send({ type: 'load_track', id: track.id, title: track.title, duration_ms: track.durationMs });
  send({ type: 'seek', position_ms: 0 });
  send({ type: 'play' });
  toast(`${track.title} — shared with the room`);
}

function advance(direction) {
  if (!library.length) {
    toast('Open a file first');
    return;
  }
  const shared = direction > 0 ? sharedNext() : null;
  if (shared) {
    playTrack(shared);
    return;
  }
  const currentIndex = library.findIndex((entry) => entry.id === roomTrack()?.id);
  const { repeat, shuffle } = settings();
  const index = direction > 0
    ? nextIndex(currentIndex, library.length, { repeat, shuffle })
    : previousIndex(currentIndex < 0 ? 0 : currentIndex, library.length, { repeat });
  if (index < 0) {
    stopSource();
    $('verdict').textContent = 'end of queue';
    return;
  }
  playTrack(library[index]);
}

function handleEnd() {
  if (endedHandled) return;
  endedHandled = true;
  stopSource();
  applyPosition(durationMs());
  const action = endAction({
    isLeader: isLeader(),
    repeat: settings().repeat,
    hasQueue: library.length > 0,
  });
  log(`end: ${action} (${isLeader() ? 'leader' : 'not leader'}, repeat ${settings().repeat})`);
  if (action === 'advance') {
    log('track ended; leader advances the room');
    advance(1);
    return;
  }
  // If the leader left right at the end, whoever leads a moment later moves the room on.
  if (action === 'wait') {
    const revision = state?.revision;
    setTimeout(() => {
      if (state?.revision !== revision || !isLeader()) return;
      log('leader left at the end; taking over');
      if (upcoming()) advance(1);
      else send({ type: 'pause' });
    }, 2_500);
  }
  // Nobody is going to advance: stop the room clock at the end instead of letting it run on.
  if (action === 'pause') send({ type: 'pause' });
  $('verdict').textContent = 'ended';
  delete $('verdict').dataset.tone;
  $('play-icon').innerHTML = PLAY_ICON;
  $('mini-icon').innerHTML = PLAY_ICON;
}

function leaderId() {
  if (members.length === 0) return null;
  const number = (id) => Number(String(id).replace(/\D/g, '')) || 0;
  return [...members].sort((a, b) => number(a.member_id) - number(b.member_id))[0]?.member_id || null;
}

function renderLeader() {
  const leader = leaderId();
  $('leader').textContent = leader ? `${leader}${leader === myMemberId ? ' (you)' : ''}` : '—';
}

function isLeader() {
  return Boolean(myMemberId) && leaderId() === myMemberId;
}

const PLAY_ICON = '<path d="M7 4v16l13-8z"/>';
const PAUSE_ICON = '<path d="M7 4h3.6v16H7zM13.4 4H17v16h-3.6z"/>';
const REPEAT_ALL = '<path d="M7 7h8a4 4 0 0 1 4 4v1"/><path d="M17 17H9a4 4 0 0 1-4-4v-1"/><path d="M7 4 4 7l3 3M17 14l3 3-3 3"/>';
const REPEAT_ONE = `${REPEAT_ALL}<text x="12" y="14.8" font-size="7" font-family="Helvetica, Arial, sans-serif" fill="currentColor" stroke="none" text-anchor="middle">1</text>`;

// ---------------------------------------------------------------- sleep timer

function renderSleep() {
  const minutes = prefs().sleepMinutes;
  let text = sleepLabel(minutes).replace(/^sleep\s*/i, '');
  if (minutes > 0 && sleepUntil) {
    text += ` · ${formatTime(Math.max(0, sleepUntil - Date.now()))}`;
  }
  $('sleep-readout').textContent = text;
  $('sleep').setAttribute('aria-pressed', String(minutes > 0));
  $('sleep').title = sleepLabel(minutes);
}

function checkSleep() {
  if (!sleepUntil) return;
  if (Date.now() < sleepUntil) {
    if (fader && prefs().fade) fader.gain.setTargetAtTime(fadeGain(sleepUntil - Date.now()), ctx.currentTime, 0.3);
    renderSleep();
    return;
  }
  setTimeout(() => fader?.gain.setTargetAtTime(1, ctx.currentTime, 0.1), 1_500);
  clearInterval(sleepTimer);
  sleepTimer = null;
  sleepUntil = 0;
  store = save(storage, setPrefs(store, { sleepMinutes: 0 }));
  if (state?.playback.status === 'playing') send({ type: 'pause' });
  renderSleep();
  toast('Sleep timer ended — paused');
}

function setSleep(minutes) {
  const value = Number(minutes) || 0;
  store = save(storage, setPrefs(store, { sleepMinutes: value }));
  clearInterval(sleepTimer);
  sleepTimer = null;
  sleepUntil = value > 0 ? Date.now() + value * 60_000 : 0;
  if (fader) fader.gain.setTargetAtTime(1, ctx.currentTime, 0.1);
  if (value > 0) sleepTimer = setInterval(checkSleep, 1_000);
  renderSleep();
}

function cycleSleep() {
  const next = nextSleep(prefs().sleepMinutes);
  setSleep(next);
  toast(sleepLabel(next));
}

// ---------------------------------------------------------------- files

function sanitiseTitle(name) {
  return String(name || 'Untitled').replace(/\.[^.]+$/, '').trim() || 'Untitled';
}

async function addFiles(fileList) {
  const files = [...(fileList || [])];
  if (files.length === 0) return;
  ensureAudio();

  let added = 0;
  for (const [index, file] of files.entries()) {
    $('track-sub').textContent = `Decoding ${index + 1} of ${files.length} · ${file.name}`;
    if (!isAudioFile(file)) {
      toast(`${file.name}: not an audio file`);
      log(`skipped ${file.name} (unsupported type)`, true);
      continue;
    }
    try {
      const id = await identify(file);
      // Tags only improve the title; the id stays file-based so every device still matches.
      let tags = readTags(new Uint8Array(await file.slice(0, 131_072).arrayBuffer()));
      // Some M4A files keep their tags at the end.
      if (!tags.title && file.size > 131_072) tags = readTags(new Uint8Array(await file.slice(-131_072).arrayBuffer()));
      if (buffers.has(id)) {
        log(`${file.name} is already in the queue`);
        continue;
      }
      const data = await file.arrayBuffer();
      const buffer = await ctx.decodeAudioData(data);
      buffers.set(id, buffer);
      fileStore.set(id, file);
      const entry = {
        id,
        title: tags.title ? `${tags.artist ? `${tags.artist} — ` : ''}${tags.title}` : sanitiseTitle(file.name),
        album: tags.album || '',
        durationMs: Math.round(buffer.duration * 1000),
        size: file.size,
        format: extensionOf(file.name),
        channels: buffer.numberOfChannels,
        sampleRate: buffer.sampleRate,
      };
      // A restored (missing) row with the same id is replaced in place, keeping queue order.
      const at = library.findIndex((item) => item.id === id);
      if (at >= 0) library[at] = entry;
      else library.push(entry);
      added += 1;
    } catch (error) {
      log(`${file.name}: ${error?.message || 'cannot decode'}`, true);
      toast(`${file.name} cannot be decoded by this browser`);
    }
  }

  renderPlaylist();
  renderTrack();
  renderCache();
  renderLibraryStats();
  if (added === 0) return;

  log(`opened ${added} file${added === 1 ? '' : 's'}; ${library.length} in queue`);
  // If the room already points at one of these files, join the timeline immediately.
  if (roomTrack() && localTrack() && state.playback.status === 'playing') schedule(state);
  if (!roomTrack() && library.length > 0) playTrack(library[0]);
  else if (roomTrack() && !localTrack()) toast(`Loaded — press play on “${roomTrack().title}”`);
}

// ---------------------------------------------------------------- rendering

/** Shows one option group. The player keeps playing while other tabs are open. */
function setTab(tab, { focus = false, replace = true } = {}) {
  activeTab = normaliseTab(tab);
  if (subOf(tab)) showSub(activeTab, subOf(tab));
  for (const name of TABS) {
    const selected = name === activeTab;
    const button = $(`tab-${name}`);
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    $(`panel-${name}`).hidden = !selected;
  }
  const hash = subFor(activeTab) ? `${activeTab}/${subFor(activeTab)}` : activeTab;
  // Also rewrites old or partial links (#sound → #network/sync) so the address is shareable.
  if (replace || (location.hash && location.hash.slice(1) !== hash)) {
    const url = new URL(location.href);
    url.hash = hash;
    history.replaceState(null, '', url);
  }
  if (activeTab === 'room') scheduleQr();
  if (activeTab === 'network') refreshNetwork();
  if (activeTab === 'settings') {
    renderSessions();
    renderCache();
    renderIdentity();
  }
  if (activeTab === 'devices') {
    renderDeviceInfo();
    listOutputs();
  }
  if (focus) $(`tab-${activeTab}`).focus();
  $('tab-more').setAttribute('aria-current', String($(`tab-${activeTab}`).classList.contains('extra')));
  renderTrack();
}

function renderHost() {
  const host = isHost();
  $('host-state').textContent = host ? 'you host' : 'guest';
  $('lock-toggle').checked = policy.locked;
  $('listen-toggle').checked = policy.listen_only;
  $('lock-toggle').disabled = !host;
  $('listen-toggle').disabled = !host;
  const locked = controlsLocked();
  for (const id of ['play', 'prev', 'next', 'rewind', 'forward', 'stop', 'ab-loop', 'mini-play', 'mini-prev', 'mini-next']) {
    $(id).disabled = locked;
  }
  $('head-count').textContent = members.length ? `· ${members.length} here` : '';
  const cov = coverage(members);
  $('coverage').hidden = !roomTrack() || !cov || cov.total < 2;
  if (cov) $('coverage').textContent = `${cov.have} of ${cov.total} listeners have this file`;
  $('presence').textContent = `${presenceLine(members)}${policy.locked ? ' · locked' : ''}${policy.listen_only ? ' · listen-only' : ''}`;
}

function showReaction({ member_id: id, emoji }) {
  const who = id === myMemberId ? 'You' : members.find((member) => member.member_id === id)?.nickname || 'Someone';
  $('react-feed').textContent = `${who} · ${REACTIONS[emoji] || emoji}`;
  const burst = $('burst');
  burst.textContent = REACTIONS[emoji] || '';
  burst.classList.remove('show');
  void burst.offsetWidth; // restart the animation for back-to-back reactions
  burst.classList.add('show');
  clearTimeout(reactTimer);
  reactTimer = setTimeout(() => {
    $('react-feed').textContent = '';
  }, 2_500);
}

/** Waveform of the room's track, drawn once per track from the decoded buffer (never stored). */
function drawWave() {
  const canvas = $('wave');
  const track = roomTrack();
  const buffer = track ? buffers.get(track.id) : null;
  const id = buffer ? `${track.id}:${canvas.clientWidth}` : null;
  if (id === waveId || activeTab !== 'player' || !canvas.clientWidth) return;
  waveId = id;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = canvas.clientWidth * ratio;
  canvas.height = canvas.clientHeight * ratio;
  const pen = canvas.getContext('2d');
  pen.clearRect(0, 0, canvas.width, canvas.height);
  if (!buffer) return;
  pen.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--ink');
  peaks(buffer.getChannelData(0), Math.floor(canvas.clientWidth / 3)).forEach((value, index) => {
    const height = Math.max(ratio, value * canvas.height);
    pen.fillRect(index * 3 * ratio, (canvas.height - height) / 2, 2 * ratio, height);
  });
}

/** Last ~6 s of |drift|, one bar per 250 ms; red past the 20 ms sync band. */
function renderMeter() {
  const meter = $('meter');
  if (meter.childElementCount !== 24) meter.replaceChildren(...Array.from({ length: 24 }, () => document.createElement('i')));
  [...meter.children].forEach((bar, index) => {
    const value = meterSamples[index - (24 - meterSamples.length)] ?? 0;
    bar.style.height = `${Math.max(2, Math.min(22, (value / 60) * 22))}px`;
    bar.classList.toggle('off', value > 20);
  });
  meter.title = meterSamples.length ? `drift, last 6 s (max ${Math.round(Math.max(...meterSamples))} ms)` : '';
}

function renderLoop() {
  $('ab-loop').setAttribute('aria-pressed', String(Boolean(abLoop)));
  $('ab-readout').textContent = !abLoop
    ? 'off'
    : abLoop.b == null ? `A ${formatTime(abLoop.a)}` : `${formatTime(abLoop.a)}–${formatTime(abLoop.b)}`;
}

function renderIdList(listId, ids, empty) {
  const list = $(listId);
  list.textContent = '';
  if (ids.length === 0) {
    const row = document.createElement('li');
    row.className = 'empty';
    row.textContent = empty;
    const go = document.createElement('button');
    go.className = 'row-action';
    go.textContent = library.length ? 'Go to queue' : 'Open files';
    go.addEventListener('click', () => (library.length ? setTab('library/queue') : $('file-input').click()));
    row.append(go);
    list.append(row);
    return;
  }
  for (const id of ids) {
    const track = library.find((entry) => entry.id === id);
    const row = document.createElement('li');
    const main = document.createElement('div');
    main.className = 'row-main';
    const title = document.createElement('div');
    title.className = 'row-title';
    title.textContent = track?.title || 'Not in this device’s queue';
    const sub = document.createElement('div');
    sub.className = 'row-sub';
    sub.textContent = `${id} · ${buffers.has(id) ? 'ready' : 'reopen the file to play'}`;
    main.append(title, sub);
    row.append(main);
    if (track) {
      const play = document.createElement('button');
      play.className = 'row-action';
      play.textContent = 'Play';
      play.addEventListener('click', () => playTrack(track));
      row.append(play);
    }
    list.append(row);
  }
}

function renderPeople() {
  const list = $('people');
  list.textContent = '';
  $('people-count').textContent = members.length ? String(members.length) : '—';
  if (members.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = 'Connecting…';
    list.append(empty);
    return;
  }
  for (const member of members) {
    const row = document.createElement('li');
    const you = member.member_id === myMemberId;
    const dot = document.createElement('span');
    dot.className = 'presence';
    dot.dataset.status = 'here';
    const main = document.createElement('div');
    main.className = 'row-main';
    const title = document.createElement('div');
    title.className = 'row-title';
    title.textContent = member.nickname;
    const sub = document.createElement('div');
    sub.className = 'row-sub';
    const status = member.status
      ? `${member.status.output}${member.status.has_track ? '' : ' · no file'}${Math.abs(member.status.drift_ms) > 40 ? ` · ${member.status.drift_ms} ms off` : ''}`
      : '';
    sub.textContent = [member.member_id, you && 'you', member.host && 'host', member.anonymous && 'anonymous · not recorded', status]
      .filter(Boolean).join(' · ');
    if (member.host) title.classList.add('host-tag');
    main.append(title, sub);
    row.append(dot, main);
    if (isHost() && !you) {
      const kick = document.createElement('button');
      kick.className = 'row-action';
      kick.textContent = 'Remove';
      kick.addEventListener('click', () => {
        if (window.confirm(`Remove ${member.nickname} from the room?`)) send({ type: 'kick', member_id: member.member_id });
      });
      row.append(kick);
    }
    list.append(row);
  }
}

function renderTrack() {
  const track = roomTrack();
  const mine = localTrack();
  const playing = state?.playback.status === 'playing';
  document.title = track ? `${track.title} · ${code} — ListenTogether` : `Room ${code} — ListenTogether`;

  $('track-title').textContent = track ? track.title : 'No track';
  if (!track) {
    $('track-sub').textContent = 'Open a file to start — everything the browser can decode';
  } else if (!mine) {
    $('track-sub').innerHTML = '<strong>Missing on this device</strong> · open the same file to hear it';
  } else {
    $('track-sub').textContent = `${playing ? 'Playing' : state?.playback.status === 'paused' ? 'Paused' : 'Ready'} · ${library.length} file${library.length === 1 ? '' : 's'} on this device`;
  }
  $('track-metadata').textContent = mine ? trackMeta(mine) : track ? 'Not decoded on this device' : '';

  $('missing').hidden = !track || Boolean(mine);
  $('missing-fetch').hidden = !track || Boolean(mine) || !fileHolder() || !('RTCPeerConnection' in window);
  if (isYt(track)) {
    $('missing').hidden = true;
    $('missing-fetch').hidden = true;
    $('track-metadata').textContent = `${track.id.startsWith('yt-') ? 'YouTube' : 'SoundCloud'} · playing in each device’s own player`;
  }
  const duration = durationMs();
  // Never show a position past the end: the room clock keeps running after a track ends.
  const position = clampPosition(currentPosition(), duration);
  $('duration').textContent = formatTime(duration);
  if (!dragging) {
    $('elapsed').textContent = formatTime(position);
    $('seekbar').value = duration > 0 ? String(Math.round((position / duration) * 1000)) : '0';
  }
  fillRange($('seekbar'), position, duration);
  $('seekbar').disabled = duration <= 0 || controlsLocked();
  drawWave();
  $('play-icon').innerHTML = playing ? PAUSE_ICON : PLAY_ICON;
  $('play').title = playing ? 'Pause' : 'Play';
  $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  $('repeat').setAttribute('aria-pressed', String(settings().repeat !== 'off'));
  $('repeat').title = repeatLabel(settings().repeat);
  $('repeat-icon').innerHTML = settings().repeat === 'one' ? REPEAT_ONE : REPEAT_ALL;
  $('shuffle').setAttribute('aria-pressed', String(settings().shuffle));
  $('shuffle').title = settings().shuffle ? 'Shuffle on' : 'Shuffle off';
  renderQueueNext();
  syncMini(track, playing, duration, position);
  renderSleep();
  updateMediaSession();
}

function fillRange(input, position, duration) {
  const percent = duration > 0 ? Math.round((Math.min(position, duration) / duration) * 100) : 0;
  input.style.setProperty('--fill', `${percent}%`);
}

/** The transport that stays on screen when another tab is open. */
function syncMini(track, playing, duration, position) {
  $('mini-title').textContent = track ? track.title : 'No track';
  $('mini-sub').textContent = !track
    ? 'idle'
    : localTrack()
      ? playing ? 'playing · in sync' : state?.playback.status ?? 'idle'
      : 'missing on this device';
  $('mini-time').textContent = `${formatTime(position)} / ${formatTime(duration)}`;
  $('mini-seek').disabled = duration <= 0 || controlsLocked();
  $('mini-seek').value = duration > 0 ? String(Math.round((position / duration) * 1000)) : '0';
  fillRange($('mini-seek'), position, duration);
  $('mini-icon').innerHTML = playing ? PAUSE_ICON : PLAY_ICON;
  $('mini-play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  const show = activeTab !== 'player';
  $('mini').hidden = !show;
  document.body.classList.toggle('mini-on', show);
}

function renderQueueNext() {
  const host = $('queue-next');
  if (!host) return;
  if (library.length === 0) {
    host.textContent = 'Queue is empty on this device.';
    return;
  }
  const shared = sharedNext();
  if (shared) {
    host.innerHTML = `Next from the room queue <b>${escapeHtml(shared.title)}</b> · ${formatTime(shared.durationMs)}`;
    return;
  }
  const current = library.findIndex((entry) => entry.id === roomTrack()?.id);
  const { repeat, shuffle } = settings();
  const index = nextIndex(current, library.length, { repeat, shuffle });
  if (index < 0) {
    host.textContent = 'End of the local queue.';
    return;
  }
  host.innerHTML = `Next <b>${escapeHtml(library[index].title)}</b> · ${formatTime(library[index].durationMs)}`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

function renderLibraryStats() {
  const total = queueDuration(library);
  const bytes = library.reduce((sum, track) => sum + (Number(track.size) || 0), 0);
  $('library-tracks').textContent = String(library.length);
  $('library-runtime').textContent = formatTime(total);
  $('library-bytes').textContent = formatBytes(bytes);
  $('library-decoded').textContent = String(buffers.size);
}

function renderPlaylist() {
  const list = $('playlist');
  list.textContent = '';
  const total = queueDuration(library);
  const visible = filterQueue(library, queueFilter);
  const saved = cleanQueue(library);
  if (JSON.stringify(saved) !== JSON.stringify(store.queue)) store = save(storage, { ...store, queue: saved });
  renderIdList('favs', store.favs, 'Star a track in the queue to keep it here.');
  renderIdList('recent', store.recent, 'Tracks the room played from this device appear here.');
  $('queue-summary').textContent = library.length === 0
    ? 'empty'
    : `${library.length} track${library.length === 1 ? '' : 's'} · ${formatTime(total)}`;
  renderLibraryStats();

  if (library.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = 'No files yet. Anything you open stays on this device.';
    list.append(empty);
    $('queue-clear').hidden = true;
    return;
  }
  $('queue-clear').hidden = false;

  if (visible.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = `No tracks match “${queueFilter}”.`;
    list.append(empty);
    return;
  }

  for (const track of visible) {
    const actual = library.indexOf(track);
    const row = document.createElement('li');
    if (track.id === roomTrack()?.id) row.className = 'playing';

    const number = document.createElement('span');
    number.className = 'row-index';
    number.textContent = String(actual + 1).padStart(2, '0');

    const main = document.createElement('div');
    main.className = 'row-main';
    const title = document.createElement('div');
    title.className = 'row-title';
    title.textContent = track.title;
    const sub = document.createElement('div');
    sub.className = 'row-sub';
    const meta = trackMeta(track);
    sub.textContent = !buffers.has(track.id)
      ? 'Missing — reopen the file to play'
      : track.id === roomTrack()?.id ? `In the room${meta ? ` · ${meta}` : ''}` : meta || 'Local';
    main.append(title, sub);

    const time = document.createElement('span');
    time.className = 'row-time';
    time.textContent = formatTime(track.durationMs);

    const actions = document.createElement('span');
    actions.className = 'row-actions';

    const up = document.createElement('button');
    up.className = 'row-action';
    up.textContent = 'Up';
    up.disabled = actual === 0 || Boolean(queueFilter);
    up.title = queueFilter ? 'Clear the filter to reorder' : 'Move earlier';
    up.addEventListener('click', () => moveTrack(track.id, -1));

    const down = document.createElement('button');
    down.className = 'row-action';
    down.textContent = 'Down';
    down.disabled = actual === library.length - 1 || Boolean(queueFilter);
    down.title = queueFilter ? 'Clear the filter to reorder' : 'Move later';
    down.addEventListener('click', () => moveTrack(track.id, 1));

    const play = document.createElement('button');
    play.className = 'row-action';
    play.textContent = 'Play';
    play.addEventListener('click', () => playTrack(track));

    const remove = document.createElement('button');
    remove.className = 'row-action';
    remove.textContent = 'Remove';
    remove.addEventListener('click', () => removeTrack(track.id));

    const star = document.createElement('button');
    star.className = 'row-action';
    star.textContent = store.favs.includes(track.id) ? 'Unstar' : 'Star';
    star.addEventListener('click', () => {
      store = save(storage, { ...store, favs: toggleId(store.favs, track.id) });
      renderPlaylist();
    });

    const suggest = document.createElement('button');
    suggest.className = 'row-action';
    suggest.textContent = 'Suggest';
    suggest.title = 'Add to the shared room queue';
    suggest.addEventListener('click', () => {
      send({ type: 'queue_add', id: track.id, title: track.title, duration_ms: track.durationMs });
      toast(`${track.title} — suggested to the room`);
    });

    actions.append(up, down, play, star, suggest, remove);
    row.append(number, main, time, actions);
    list.append(row);
  }
}

function applyPosition(position) {
  $('elapsed').textContent = formatTime(position);
  const duration = durationMs();
  if (duration > 0) $('seekbar').value = String(Math.round((Math.min(position, duration) / duration) * 1000));
  fillRange($('seekbar'), position, duration);
  $('mini-time').textContent = `${formatTime(position)} / ${formatTime(duration)}`;
  if (duration > 0) $('mini-seek').value = String(Math.round((Math.min(position, duration) / duration) * 1000));
  fillRange($('mini-seek'), position, duration);
}

function moveTrack(id, delta) {
  const index = library.findIndex((entry) => entry.id === id);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= library.length) return;
  library = moveItem(library, index, target);
  renderPlaylist();
  renderTrack();
  renderQueueNext();
}

function removeTrack(id) {
  const before = library;
  const buffer = buffers.get(id);
  library = library.filter((entry) => entry.id !== id);
  buffers.delete(id);
  if (roomTrack()?.id === id) stopSource();
  renderPlaylist();
  renderTrack();
  renderCache();
  toast('Removed from this device', () => {
    library = before;
    if (buffer) buffers.set(id, buffer);
    renderPlaylist();
    renderTrack();
    renderCache();
  });
}

function tick() {
  if (!state) return;
  const playing = state.playback.status === 'playing';
  if (!playing) return;

  const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (nowMs - lastMediaUpdate > 1_000) {
    lastMediaUpdate = nowMs;
    updateMediaSession();
  }

  const raw = currentPosition();
  const duration = durationMs();
  // Leader hands over ~2 s early so every device can schedule the next track to the sample.
  if (isLeader() && !controlsLocked() && handedOver !== state.revision && duration > 0) {
    const remaining = duration - raw;
    const fadeMs = settingsFade() * 1000;
    if (remaining > 0 && remaining < fadeMs + 2_000) {
      handedOver = state.revision;
      const next = upcoming();
      if (next) {
        send({
          type: 'play_next', id: next.id, title: next.title, duration_ms: next.durationMs,
          at_ms: Math.round(clock.serverNow(0) + remaining - fadeMs),
        });
        log(`gapless: “${next.title}” queued for ${Math.round(remaining - fadeMs)} ms from now`);
      }
    }
  }
  const expected = duration > 0 ? Math.min(raw, duration) : raw;

  if (!dragging && !miniDragging) {
    applyPosition(expected);
    $('elapsed').textContent = formatTime(expected);
  }

  if (trackEnded(raw, duration)) {
    handleEnd();
    return;
  }

  const loopBack = loopSeek(abLoop, expected);
  if (loopBack != null && Date.now() - lastLoopSeek > 1_500) {
    lastLoopSeek = Date.now();
    seekTo(loopBack);
    return;
  }

  if (!anchor || !ctx || ctx.state !== 'running') return;

  const now = ctx.currentTime;
  if (now >= anchor.startCtx) {
    const from = Math.max(anchor.startCtx, lastCtx ?? anchor.startCtx);
    const dt = Math.max(0, now - from);
    anchor.progress += dt * 1000 * anchor.rate;
  }
  lastCtx = now;

  const played = anchor.basePos + anchor.progress;
  const drift = played - latencyMs() - expected;
  const magnitude = Math.abs(drift);
  // Coarse on purpose: the room only needs "in sync or not", and a steady value is not re-sent.
  lastDrift = magnitude > 40 ? Math.round(drift / 50) * 50 : 0;
  const verdict = magnitude <= 20 ? 'in sync' : magnitude < 600 ? 'correcting' : 'resyncing';
  setMetric('drift', drift.toFixed(1), magnitude <= 20 ? 'ok' : 'warn');
  if (nowMs - lastMeterAt > 250) {
    lastMeterAt = nowMs;
    meterSamples.push(magnitude);
    if (meterSamples.length > 24) meterSamples.shift();
    renderMeter();
  }
  $('verdict').textContent = verdict;
  $('verdict').dataset.tone = magnitude <= 20 ? 'ok' : 'warn';

  const correction = driftCorrection(drift);
  if (correction.kind !== lastCorrection) {
    lastCorrection = correction.kind;
    $('corr').textContent = correction.kind === 'rate' ? `${correction.rate.toFixed(2)}×` : correction.kind;
  }
  if (correction.kind === 'rate') {
    if (anchor.rate !== correction.rate) {
      anchor.rate = correction.rate;
      source?.playbackRate.setTargetAtTime(correction.rate, now, 0.05);
    }
  } else if (anchor.rate !== 1) {
    anchor.rate = 1;
    source?.playbackRate.setTargetAtTime(1, now, 0.05);
  }
  $('rate').textContent = `${anchor.rate.toFixed(2)}×`;

  if (correction.kind === 'seek') {
    log(`hard resync at drift ${drift.toFixed(0)} ms`);
    schedule(state);
  }
}

let tickTimer = null;
let tickMs = 0;
function setTickRate(ms) {
  if (ms === tickMs) return;
  clearInterval(tickTimer);
  tickMs = ms;
  tickTimer = setInterval(tick, ms);
}

// ---------------------------------------------------------------- output, EQ, devices

function renderOutput() {
  const preset = store.output?.preset || 'wired';
  const latency = latencyMs();
  const label = OUTPUT_PRESETS.find((entry) => entry.id === preset)?.label || 'Wired';

  $('output-select').value = preset;
  $('output-custom-row').hidden = preset !== 'custom';
  $('output-custom').value = String(store.output?.customMs ?? 0);
  $('output-readout').textContent = latency > 0 ? `${label} · ${latency} ms` : label;
  $('output-hint').textContent = latency > 0
    ? `The file starts ${latency} ms early so the sound leaves the speaker on the room timeline.`
    : 'No output delay assumed. Choose Bluetooth for wireless headphones — A2DP adds 150–250 ms the browser cannot report.';
  $('sync-output').textContent = `${latency} ms`;
  renderDeviceInfo();
}

function updateOutput(patch) {
  store = save(storage, setOutput(store, patch));
  renderOutput();
  if (state?.playback.status === 'playing' && audioReady) schedule(state);
}

function renderEq() {
  const bands = equalizer();
  EQ_FREQUENCIES.forEach((frequency, index) => {
    const input = $(`eq-${frequency}`);
    input.value = String(bands[index]);
    input.title = `${bands[index] > 0 ? '+' : ''}${bands[index]} dB`;
    input.style.setProperty('--fill', `${((bands[index] + 12) / 24) * 100}%`);
  });
  $('eq-preset').value = presetFor(bands);
}

function updateEq(bands) {
  store = save(storage, setEqualizer(store, { bands }));
  applyEq();
  renderEq();
}

function renderPrefs() {
  const current = prefs();
  $('mono-toggle').checked = current.mono;
  $('wakelock-toggle').checked = current.wakeLock;
  $('media-session-toggle').checked = current.mediaSession;
  $('reduce-motion-toggle').checked = current.reduceMotion || osReduce;
  $('fade-toggle').checked = current.fade;
  $('crossfade').value = String(current.crossfade || 0);
  $('large-toggle').checked = current.large;
  $('contrast-toggle').checked = current.contrast;
  $('theme-label').textContent = THEME_NAMES[current.theme];
  for (const button of document.querySelectorAll('[data-theme-pick]')) {
    button.setAttribute('aria-checked', String(button.dataset.themePick === current.theme));
  }
  $('onboard').hidden = current.onboarded;
  const root = document.documentElement;
  root.dataset.theme = current.theme;
  root.classList.toggle('reduce-motion', current.reduceMotion || osReduce);
  root.classList.toggle('large', current.large);
  root.classList.toggle('contrast', current.contrast);
  // The phone's status bar follows the page, including System in dark mode.
  document.querySelector('meta[name="theme-color"]').content = getComputedStyle(root).getPropertyValue('--paper').trim();
  waveId = null;
  applyMono();
  updateMediaSession();
}

function setPref(key, value) {
  store = save(storage, setPrefs(store, { [key]: value }));
  renderPrefs();
}

async function syncWakeLock() {
  const wanted = prefs().wakeLock;
  if (!wanted) {
    if (wakeLock) {
      try {
        await wakeLock.release();
      } catch {
        // already released
      }
      wakeLock = null;
    }
    return;
  }
  if (!('wakeLock' in navigator)) {
    toast('Wake Lock is not supported here');
    setPref('wakeLock', false);
    return;
  }
  if (wakeLock) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => {
      wakeLock = null;
    });
    log('screen wake lock acquired');
  } catch {
    toast('Wake lock was blocked by the browser');
    setPref('wakeLock', false);
  }
}

function markCapability(id, supported) {
  const el = $(id);
  if (!el) return;
  el.textContent = supported ? 'yes' : 'no';
  el.dataset.tone = supported ? 'ok' : 'warn';
}

function renderCapabilities() {
  markCapability('cap-audio', Boolean(window.AudioContext || window.webkitAudioContext));
  markCapability('cap-sink', sinkSupported());
  markCapability('cap-media', 'mediaSession' in navigator);
  markCapability('cap-wake', 'wakeLock' in navigator);
  markCapability('cap-share', canNativeShare());
  markCapability('cap-secure', Boolean(window.isSecureContext));
  markCapability('cap-sw', 'serviceWorker' in navigator && window.isSecureContext);
}

/** Larger of the browser's reported latency and the live output-timestamp reading; null if neither. */
function measuredNow() {
  if (!ctx) return null;
  liveLatency = pipelineMs(ctx.currentTime, ctx.getOutputTimestamp?.(), performance.now());
  const best = Math.max(measuredOutputMs(ctx) ?? -1, liveLatency ?? -1);
  return best < 0 ? null : best;
}

function renderDeviceInfo() {
  const preset = store.output?.preset || 'wired';
  const label = OUTPUT_PRESETS.find((entry) => entry.id === preset)?.label || 'Wired';
  const calibration = store.calibration || { offsetMs: 0, at: 0 };
  $('device-output').textContent = label;
  $('device-sample').textContent = ctx ? `${(ctx.sampleRate / 1000).toFixed(1)} kHz` : '—';
  $('device-base').textContent = ctx ? `${(ctx.baseLatency * 1000).toFixed(1)} ms` : '—';
  $('device-calibration').textContent = calibration.at ? `${calibration.offsetMs} ms` : '—';
  const measured = measuredNow();
  $('measured-latency').textContent = !ctx ? 'start audio first' : measured == null ? 'not reported' : `${measured} ms`;
  $('use-measured').disabled = measured == null;
  $('device-id-readout').textContent = anonymous ? 'device hidden · anonymous' : store.device.id;
  renderCapabilities();
  if (calibration.at && !calibrationRun?.result) {
    $('calib-readout').textContent = `${calibration.offsetMs} ms · measured ${timeAgo(calibration.at)}`;
  }
}

function playClick(when) {
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const envelope = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.value = 880;
  envelope.gain.setValueAtTime(0.0001, when);
  envelope.gain.exponentialRampToValueAtTime(0.25, when + 0.005);
  envelope.gain.exponentialRampToValueAtTime(0.0001, when + 0.07);
  // Calibration must be audible even when the music is muted or the volume is down.
  osc.connect(envelope).connect(ctx.destination);
  osc.start(when);
  osc.stop(when + 0.09);
}

function startCalibration() {
  ensureAudio();
  if (calibrationRun?.timer) clearTimeout(calibrationRun.timer);
  const base = ctx.currentTime * 1000 + 300;
  const expected = expectedTaps({ count: 4, intervalMs: 600, startMs: base });
  for (const at of expected) playClick(at / 1000);
  const endAt = expected[expected.length - 1] + 1_200;
  calibrationRun = {
    expected,
    taps: [],
    active: true,
    result: null,
    timer: setTimeout(finishCalibration, Math.max(0, endAt - ctx.currentTime * 1000)),
  };
  $('calib-tap').disabled = false;
  $('calib-apply').disabled = true;
  $('calib-start').textContent = 'Restart';
  $('calib-readout').textContent = 'Tap with the clicks';
  $('calib-pad').classList.add('active');
  log('calibration click train started');
}

function tapCalibration() {
  if (!calibrationRun?.active || !ctx) return;
  calibrationRun.taps.push(ctx.currentTime * 1000);
  const left = calibrationRun.expected.length - calibrationRun.taps.length;
  $('calib-readout').textContent = left > 0 ? `${left} tap${left === 1 ? '' : 's'} to go` : 'Measuring…';
  if (calibrationRun.taps.length >= calibrationRun.expected.length) finishCalibration();
}

function finishCalibration() {
  const run = calibrationRun;
  if (!run) return;
  clearTimeout(run.timer);
  run.active = false;
  $('calib-pad').classList.remove('active');
  $('calib-tap').disabled = true;
  $('calib-start').textContent = 'Start test';
  const result = tapOffset(run.taps, run.expected);
  if (!result) {
    $('calib-readout').textContent = 'Need four taps';
    calibrationRun = null;
    return;
  }
  run.result = result;
  calibrationRun = run;
  $('calib-readout').textContent = calibrationLabel(result);
  $('calib-apply').disabled = false;
  log(`calibration: ${result.offsetMs} ms from ${result.samples} taps`);
}

function applyCalibration() {
  const result = calibrationRun?.result;
  if (!result) return;
  store = save(storage, setCalibration(store, { offsetMs: result.offsetMs, at: Date.now() }));
  store = save(storage, setOutput(store, { preset: 'custom', customMs: result.offsetMs }));
  renderOutput();
  renderDeviceInfo();
  if (state?.playback.status === 'playing' && audioReady) schedule(state);
  toast(`Output delay set to ${result.offsetMs} ms`);
}

function testTone() {
  ensureAudio();
  const at = ctx.currentTime + 0.05;
  const osc = ctx.createOscillator();
  const envelope = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.value = 440;
  envelope.gain.setValueAtTime(0.0001, at);
  envelope.gain.exponentialRampToValueAtTime(0.18, at + 0.02);
  envelope.gain.exponentialRampToValueAtTime(0.0001, at + 0.7);
  // A test tone bypasses the local EQ and mute so it can prove the output path.
  osc.connect(envelope).connect(ctx.destination);
  osc.start(at);
  osc.stop(at + 0.75);
  toast('Test tone');
}

// ---------------------------------------------------------------- media session

function updateMediaSession() {
  if (!('mediaSession' in navigator)) return;
  try {
    if (!prefs().mediaSession) {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = 'none';
      return;
    }
    const track = roomTrack();
    if (typeof MediaMetadata !== 'undefined' && track) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: localTrack()?.album || 'ListenTogether',
        album: `Room ${code} · ${members.length} listening`,
        artwork: [{ src: '/icon.svg', sizes: '512x512', type: 'image/svg+xml' }],
      });
    } else {
      navigator.mediaSession.metadata = null;
    }
    const playing = state?.playback.status === 'playing';
    navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
    const duration = durationMs();
    if (duration > 0 && typeof navigator.mediaSession.setPositionState === 'function') {
      try {
        navigator.mediaSession.setPositionState({
          duration: duration / 1000,
          playbackRate: anchor?.rate || 1,
          position: Math.min(currentPosition(), duration) / 1000,
        });
      } catch {
        // Some browsers reject a position beyond the declared duration while it settles.
      }
    }
  } catch {
    // Media Session is best-effort.
  }
}

function installMediaSession() {
  if (!('mediaSession' in navigator)) return;
  const set = (action, handler) => {
    try {
      navigator.mediaSession.setActionHandler(action, handler);
    } catch {
      // Action not supported by this browser.
    }
  };
  const whenOn = (handler) => (...args) => {
    if (prefs().mediaSession) return handler(...args);
  };
  set('play', whenOn(() => togglePlay()));
  set('pause', whenOn(() => togglePlay()));
  set('previoustrack', whenOn(() => advance(-1)));
  set('nexttrack', whenOn(() => advance(1)));
  set('seekbackward', whenOn((details) => seekTo(currentPosition() - (details.seekOffset || 10) * 1000)));
  set('seekforward', whenOn((details) => seekTo(currentPosition() + (details.seekOffset || 10) * 1000)));
  set('seekto', whenOn((details) => {
    if (typeof details.seekTime === 'number') seekTo(details.seekTime * 1000);
  }));
  set('stop', whenOn(() => stopPlayback()));
}

// ---------------------------------------------------------------- friends

function renderFriends() {
  const list = $('friends');
  list.textContent = '';
  const decorated = friendsWithPresence(store, members);
  $('friend-count').textContent = String(decorated.length);

  if (decorated.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = 'No friends saved.';
    list.append(empty);
    return;
  }

  for (const friend of decorated) {
    const row = document.createElement('li');

    const dot = document.createElement('span');
    dot.className = 'presence';
    dot.dataset.status = friend.status;
    dot.title = friend.status === 'here' ? 'In this room' : 'Not in this room';

    const main = document.createElement('div');
    main.className = 'row-main';
    const title = document.createElement('div');
    title.className = 'row-title';
    title.textContent = friend.nickname;
    const sub = document.createElement('div');
    sub.className = 'row-sub';
    sub.textContent = friend.deviceId ? friend.deviceId.slice(0, 14) : 'by nickname';
    main.append(title, sub);

    const invite = document.createElement('button');
    invite.className = 'row-action';
    invite.textContent = 'Invite';
    invite.addEventListener('click', async () => {
      const message = inviteMessage(anonymous ? 'Anonymous' : store.device.nickname, currentUrl(), code);
      if (await copyText(message, `Invite for ${friend.nickname} copied`)) noteShare('link');
    });

    const drop = document.createElement('button');
    drop.className = 'row-action';
    drop.textContent = 'Remove';
    drop.addEventListener('click', () => {
      store = save(storage, removeFriend(store, friend.id));
      renderFriends();
      renderCache();
    });

    row.append(dot, main, invite, drop);
    list.append(row);
  }
}

function addFriendFromForm(event) {
  event.preventDefault();
  const nickname = $('friend-name').value.trim();
  const deviceId = $('friend-device').value.trim();
  const error = $('friend-error');
  error.hidden = true;

  if (!nickname && !deviceId) {
    error.textContent = 'Add a nickname, a device ID, or both.';
    error.hidden = false;
    return;
  }
  if (deviceId && !/^[A-Za-z0-9_-]{8,64}$/.test(deviceId)) {
    error.textContent = 'Device IDs are 8–64 letters, digits, dashes or underscores.';
    error.hidden = false;
    return;
  }

  const result = addFriend(store, { nickname, deviceId, at: Date.now() });
  if (!result.added) {
    error.textContent = `${nickname || deviceId} is already saved.`;
    error.hidden = false;
    return;
  }
  store = save(storage, result.state);
  $('friend-form').reset();
  renderFriends();
  renderCache();
  toast(`${nickname || deviceId} added`);
}

// ---------------------------------------------------------------- sessions, identity, cache

function startSession() {
  if (anonymous || sessionStartedAt) return;
  sessionStartedAt = Date.now();
  store = save(storage, recordSession(store, { room: code, at: sessionStartedAt }));
  renderSessions();
  renderCache();
}

function endSession() {
  if (!sessionStartedAt) return;
  store = save(storage, finishLatestSession(store, { at: Date.now() }));
  sessionStartedAt = null;
  renderSessions();
  renderCache();
}

function renderSessions() {
  const list = $('sessions');
  list.textContent = '';
  $('sessions-summary').textContent = store.sessions.length === 0
    ? (anonymous ? 'Anonymous mode: new sessions are not recorded.' : 'No sessions recorded.')
    : `${store.sessions.length} recorded on this device`;

  if (store.sessions.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = anonymous ? 'Nothing is written while anonymous.' : 'Join a room to start a session.';
    list.append(empty);
    return;
  }

  for (const session of store.sessions.slice(0, 10)) {
    const row = document.createElement('li');
    const main = document.createElement('div');
    main.className = 'row-main';
    const title = document.createElement('div');
    title.className = 'row-title num';
    title.textContent = session.room;
    const sub = document.createElement('div');
    sub.className = 'row-sub';
    const live = sessionStartedAt && session.at === sessionStartedAt && session.room === code;
    const duration = live ? 'live' : formatTime(session.durationMs);
    sub.textContent = `${timeAgo(session.at)} · ${duration}`;
    main.append(title, sub);

    if (session.room === code) {
      row.append(main);
    } else {
      const open = document.createElement('button');
      open.className = 'row-action';
      open.textContent = 'Open';
      open.addEventListener('click', () => {
        window.location.href = `/r/${session.room}`;
      });
      row.append(main, open);
    }
    list.append(row);
  }
}

function renderIdentity() {
  $('nickname').value = store.device.nickname;
  $('nickname').disabled = anonymous;
  $('device-label').textContent = anonymous ? 'device hidden · anonymous' : store.device.id;
  $('device-label').title = anonymous ? 'Anonymous mode' : store.device.id;
  $('settings-device-id').textContent = anonymous ? 'hidden' : store.device.id;
  $('settings-identity-mode').textContent = anonymous ? 'Anonymous' : 'Named';
  $('anon-toggle').checked = anonymous;
  $('anon-badge').hidden = !anonymous;
  $('anon-note').textContent = anonymous
    ? 'Anonymous mode is on: the room sees only “Anonymous”, and new shares, rooms and sessions are not written locally. It stays on for this tab, including reloads, until you turn it off.'
    : 'Anonymous mode hides your name and device from the room and stops new shares, rooms and sessions from being written locally. It stays on for this tab until you turn it off.';
  renderDeviceInfo();
}

function setAnonymousMode(value) {
  const next = Boolean(value);
  if (next === anonymous) return;
  if (next) endSession();
  anonymous = next;
  try {
    if (next) session?.setItem(ANON_KEY, '1');
    else session?.removeItem(ANON_KEY);
  } catch {
    // Private mode: the choice still lasts for this page.
  }
  renderIdentity();
  renderHistory();
  renderRooms();
  renderSessions();
  connect();
  toast(anonymous ? 'Anonymous mode on — nothing new is recorded' : 'Anonymous mode off');
}

function renderCache() {
  $('cache-bytes').textContent = formatBytes(localBytes(store));
  $('cache-audio').textContent = formatBytes(library.reduce((sum, track) => sum + (Number(track.size) || 0), 0));
  $('cache-tracks').textContent = String(library.length);
  $('cache-sessions').textContent = String(store.sessions.length);
  $('storage-key').textContent = `storage ${STORAGE_KEY}`;
}

function exportData() {
  const payload = anonymous
    ? {
        exportedAt: new Date().toISOString(),
        anonymous: true,
        room: code,
        note: 'Anonymous mode: identity, friends, sessions and sharing history are omitted.',
      }
    : buildExport({ store, library, room: code });
  downloadText(`listentogether-${code}.json`, JSON.stringify(payload, null, 2));
  toast(anonymous ? 'Anonymous export saved' : 'Local data exported');
}

function resetIdentity() {
  if (anonymous) {
    toast('Turn off anonymous mode first');
    return;
  }
  if (!window.confirm('Create a new device identity on this device?')) return;
  const nickname = store.device.nickname;
  store = save(storage, rememberDevice({ ...store, device: null }, { nickname, at: Date.now() }));
  renderIdentity();
  renderCache();
  connect();
  toast('New device identity created');
}

function clearAudioCache() {
  const before = library;
  const kept = new Map(buffers);
  library = [];
  buffers.clear();
  stopSource();
  renderPlaylist();
  renderTrack();
  renderCache();
  toast('Audio cache cleared', () => {
    library = before;
    for (const [id, buffer] of kept) buffers.set(id, buffer);
    renderPlaylist();
    renderTrack();
    renderCache();
  });
}

// ---------------------------------------------------------------- network diagnostics

function networkSummary() {
  const connection = navigator.connection || {};
  return {
    state: $('conn').textContent,
    origin: location.origin,
    host: location.host,
    ws: `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`,
    lan: lanOrigin || 'not reported',
    mode: linkModeLabel(),
    online: navigator.onLine ? 'yes' : 'no',
    effective: connection.effectiveType || 'unknown',
    downlink: typeof connection.downlink === 'number' ? `${connection.downlink} Mb/s` : 'unknown',
    clockOffset: Number.isFinite(clock.offsetMs) ? `${clock.offsetMs.toFixed(1)} ms` : '—',
    clockRtt: Number.isFinite(clock.bestRttMs) ? `${clock.bestRttMs.toFixed(1)} ms` : '—',
    room: code,
  };
}

function renderNetwork() {
  // Keep the fresh clock numbers even when the last HTTP check is older.
  const summary = { ...(lastNetwork || networkSummary()), ...networkSummary() };
  $('net-origin').textContent = summary.origin;
  $('net-ws').textContent = summary.ws;
  $('net-online').textContent = summary.online;
  $('net-effective').textContent = summary.effective;
  $('net-downlink').textContent = summary.downlink;
  $('net-offset').textContent = summary.clockOffset;
  $('net-host').textContent = summary.host;
  $('net-lan').textContent = summary.lan;
  $('net-mode').textContent = summary.mode;
  $('net-clock-rtt').textContent = summary.clockRtt;
  $('link-mode').textContent = summary.mode;
}

async function refreshNetwork() {
  const started = performance.now();
  let health = '—';
  let latency = '—';
  try {
    const response = await fetch('/health', { cache: 'no-store' });
    health = response.ok ? 'ok' : `http ${response.status}`;
    latency = `${(performance.now() - started).toFixed(0)} ms`;
  } catch {
    health = 'unreachable';
  }

  let addresses = [];
  try {
    const response = await fetch('/api/network', { cache: 'no-store' });
    const data = await response.json();
    addresses = Array.isArray(data.addresses) ? data.addresses : [];
  } catch {
    addresses = [];
  }

  if (addresses.length > 0) {
    if (!lanOrigin) lanOrigin = `http://${addresses[0]}:${location.port || '80'}`;
    $('net-addresses').textContent = addresses.map((address) => `http://${address}:${location.port || '80'}`).join('  ·  ');
    $('net-lan').textContent = lanOrigin;
    $('net-hint').textContent = `A phone on the same network can open ${lanOrigin}/r/${code}.`;
  } else {
    $('net-addresses').textContent = 'No LAN addresses reported. This is expected on a public server or when the host has no route.';
  }

  lastNetwork = {
    ...networkSummary(),
    health,
    latency,
    addresses,
  };
  $('net-health').textContent = health;
  $('net-latency').textContent = latency;
  renderNetwork();
  netLog(`check · health ${health} · ${latency} · ${addresses.length} LAN address${addresses.length === 1 ? '' : 'es'}`);
  return lastNetwork;
}

/** One button that proves each optional capability instead of failing silently. */
async function runSelfCheck() {
  const results = [];
  const check = (name, ok, detail = '') => {
    const entry = { name, ok: Boolean(ok), detail };
    results.push(entry);
    netLog(`${entry.ok ? 'pass' : 'FAIL'} · ${name}${detail ? ` · ${detail}` : ''}`);
    return entry.ok;
  };

  netLog('self-check started');
  check('secure context', window.isSecureContext, window.isSecureContext ? 'yes' : 'device names and share need HTTPS or localhost');
  check('localStorage', Boolean(storage), storage ? 'available' : 'blocked');
  check('sessionStorage', Boolean(session), session ? 'available' : 'blocked');
  check('WebSocket', 'WebSocket' in window);
  check('Web Audio', Boolean(window.AudioContext || window.webkitAudioContext));
  check('file API', 'File' in window && 'FileReader' in window && 'Blob' in window);
  check('clipboard', Boolean(navigator.clipboard?.writeText) || typeof document.execCommand === 'function');
  check('Media Session', 'mediaSession' in navigator);
  check('Wake Lock', 'wakeLock' in navigator);
  check('share sheet', canNativeShare());
  check('output switching', sinkSupported());
  check('QR encoder', await import('/vendor/qrcode.mjs').then(() => true).catch(() => false));
  check('socket live', socket?.readyState === WebSocket.OPEN, socket ? `state ${socket.readyState}` : 'no socket');
  check('clock sample', Number.isFinite(clock.offsetMs), Number.isFinite(clock.offsetMs) ? `${clock.offsetMs.toFixed(1)} ms` : 'not yet');
  check('output delay', Number.isFinite(latencyMs()), `${latencyMs()} ms`);

  try {
    const response = await fetch('/health', { cache: 'no-store' });
    check('server /health', response.ok, `http ${response.status}`);
  } catch (error) {
    check('server /health', false, error?.message || 'unreachable');
  }

  try {
    ensureAudio();
    if (ctx?.resume) await ctx.resume().catch(() => {});
    check('audio context', ctx?.state === 'running', ctx?.state || 'missing');
  } catch (error) {
    check('audio context', false, error?.message || 'blocked');
  }

  const passed = results.filter((entry) => entry.ok).length;
  lastSelfCheck = results;
  const failed = results.filter((entry) => !entry.ok);
  toast(`${passed}/${results.length} checks passed${failed.length ? ` · ${failed.length} need attention` : ''}`);
  if (failed.length) log(`self-check: ${failed.map((entry) => entry.name).join(', ')}`, true);
  return results;
}

// ---------------------------------------------------------------- protocol

function ping() {
  if (socket?.readyState === WebSocket.OPEN && isStale(lastPong, Date.now())) {
    netLog('no reply for 5 s; reconnecting');
    connect();
    return;
  }
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'ping', t0: Date.now() }));
  }
}

function connect() {
  const seq = ++connectionSeq;
  clearTimeout(reconnectTimer);
  lastPong = 0;
  lastStatus = '';
  if (socket) {
    socketClosed = true;
    try {
      socket.close();
    } catch {
      // already closing
    }
    socket = null;
  }
  socketClosed = false;

  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  const params = new URLSearchParams({ room: code });
  if (anonymous) {
    params.set('anon', '1');
  } else {
    params.set('name', store.device.nickname);
    params.set('device', store.device.id);
  }
  socket = new WebSocket(`${scheme}://${location.host}/ws?${params}`);
  setConnection('pending', 'connecting');
  netLog(`socket connecting to room ${code}${anonymous ? ' anonymously' : ''}`);

  socket.addEventListener('open', () => {
    if (seq !== connectionSeq) return;
    reconnectAttempts = 0;
    setConnection('online', 'live');
    log('socket open');
    netLog('socket open');
    // A short burst settles the offset in well under a second; the interval keeps it fresh.
    [0, 100, 250, 500].forEach((delay) => setTimeout(ping, delay));
    renderNetwork();
  });

  socket.addEventListener('message', async (event) => {
    if (seq !== connectionSeq) return;
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }

    if (message.type === 'welcome') {
      myMemberId = message.member_id;
      if (message.room && message.room !== code) {
        code = message.room;
        window.history.replaceState(null, '', `/r/${code}`);
        renderShare();
      }
      members = message.members || [];
      const before = lastRoom === message.room && state ? { state, position: currentPosition(), policy, queue: roomQueue } : null;
      lastRoom = message.room;
      policy = message.policy || policy;
      renderHost();
      // Server restarted (fresh room, revision 0): the host puts back what the room was doing.
      if (before && message.state.revision === 0 && before.state.track && isHost()) {
        const { track, playback } = before.state;
        send({ type: 'load_track', id: track.id, title: track.title, duration_ms: track.duration_ms });
        send({ type: 'seek', position_ms: Math.round(before.position) });
        if (playback.status === 'playing') send({ type: 'play' });
        if (before.policy.locked || before.policy.listen_only) send({ type: 'policy', ...before.policy });
        for (const item of before.queue) send({ type: 'queue_add', id: item.id, title: item.title, duration_ms: item.duration_ms });
        netLog('room restored after a server restart');
      }
      const me = members.find((member) => member.member_id === myMemberId);
      if (me?.anonymous) anonymous = true;
      renderIdentity();
      renderLeader();
      applyState(message.state);
      rememberThisRoom();
      startSession();
      renderPeople();
      renderFriends();
      renderRooms();
      renderHistory();
      log(`joined ${code} as ${message.member_id}${anonymous ? ' (anonymous)' : ''}`);
      netLog(`joined ${code}${anonymous ? ' anonymously' : ''}`);
    } else if (message.type === 'state') {
      applyState(message.state);
    } else if (message.type === 'roster') {
      members = message.members || [];
      policy = message.policy || policy;
      renderHost();
      renderTrack();
      $('listeners').textContent = members.length ? `${members.length} listener${members.length === 1 ? '' : 's'}` : '—';
      renderLeader();
      renderPeople();
      renderFriends();
    } else if (message.type === 'signal') {
      (await getTransfer()).handle(message.from, message.data);
    } else if (message.type === 'queue') {
      roomQueue = message.items || [];
      renderRoomQueue();
    } else if (message.type === 'reaction') {
      showReaction(message);
    } else if (message.type === 'pong') {
      lastPong = Date.now();
      if (clock.observe(message.t0, message.t1, message.t2, Date.now())) {
        setMetric('offset', clock.offsetMs.toFixed(1));
        setMetric('rtt', clock.bestRttMs.toFixed(1));
        if (activeTab === 'network') renderNetwork();
      }
    } else if (message.type === 'error') {
      log(`server error: ${message.message}`, true);
      // Removed or locked out: retrying would only knock on the same door.
      if (/removed by the host|locked/.test(message.message)) {
        socketClosed = true;
        setConnection('offline', /locked/.test(message.message) ? 'locked' : 'removed');
      }
      netLog(`server error: ${message.message}`);
      toast(message.message);
    }
  });

  socket.addEventListener('close', () => {
    if (seq !== connectionSeq) return;
    socket = null;
    if (socketClosed) return;
    setConnection('offline', 'reconnecting');
    netLog('socket closed; reconnecting');
    const delay = reconnectDelay(reconnectAttempts);
    reconnectAttempts += 1;
    log(`disconnected; retrying in ${delay} ms`, true);
    reconnectTimer = setTimeout(connect, delay);
  });
}

function applyState(next) {
  if (!next) return;
  const previousTrack = state?.track?.id || null;
  state = next;
  syncYt();

  $('rev').textContent = String(next.revision);
  $('state').textContent = next.playback.status.replace('_', ' ');
  $('listeners').textContent = members.length ? `${members.length} listener${members.length === 1 ? '' : 's'}` : '—';
  renderPeople();

  if ((next.track?.id || null) !== previousTrack) {
    endedHandled = false;
    abLoop = null;
    renderLoop();
    if (next.track && !anonymous && library.some((entry) => entry.id === next.track.id)) {
      store = save(storage, { ...store, recent: pushId(store.recent, next.track.id) });
    }
  }

  if (next.playback.status !== 'playing') {
    stopSource();
    setTickRate(500);
    setMetric('drift', '—');
    setMetric('corr', 'none');
    $('verdict').textContent = next.playback.status === 'paused' ? 'Paused' : 'Idle';
    delete $('verdict').dataset.tone;
    $('rate').textContent = '1.00×';
    renderTrack();
    renderPlaylist();
    updateMediaSession();
    return;
  }

  setTickRate(50);
  if (!audioReady) {
    $('audio-hint').hidden = false;
    renderTrack();
    renderPlaylist();
    updateMediaSession();
    return;
  }

  schedule(next);
  renderTrack();
  renderPlaylist();
  updateMediaSession();

  // A background tab throttles the correction timer, so a late state frame may be the first
  // thing to notice the track ended. Handle it here as well as in the tick loop.
  if (trackEnded(positionAt(next, clock.serverNow(Number($('skew').value))), durationMs())) {
    handleEnd();
  }
}

// ---------------------------------------------------------------- wiring

// Tabs: one group of options at a time, addressable by hash, arrows on the tab bar.
for (const name of TABS) {
  const button = $(`tab-${name}`);
  button.addEventListener('click', () => setTab(name));
  button.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Home') setTab(TABS[0], { focus: true });
    else if (event.key === 'End') setTab(TABS[TABS.length - 1], { focus: true });
    else setTab(stepTab(activeTab, event.key === 'ArrowRight' ? 1 : -1), { focus: true });
  });
}

window.addEventListener('hashchange', () => setTab(location.hash, { replace: false }));

$('mini-play').addEventListener('click', () => {
  ensureAudio();
  togglePlay();
});
$('mini-prev').addEventListener('click', () => advance(-1));
$('mini-next').addEventListener('click', () => advance(1));
$('mini-seek').addEventListener('input', () => {
  miniDragging = true;
  const duration = durationMs();
  $('mini-time').textContent = `${formatTime((Number($('mini-seek').value) / 1000) * duration)} / ${formatTime(duration)}`;
});
$('mini-seek').addEventListener('change', () => {
  miniDragging = false;
  const duration = durationMs();
  if (duration > 0) seekTo((Number($('mini-seek').value) / 1000) * duration);
});

$('queue-clear').addEventListener('click', () => {
  clearAudioCache();
});

$('queue-filter').addEventListener('input', (event) => {
  queueFilter = event.target.value;
  renderPlaylist();
});

$('queue-sort').addEventListener('change', (event) => {
  const key = event.target.value;
  if (key !== 'queue') {
    library = sortQueue(library, key);
    renderPlaylist();
    renderTrack();
    toast(`Queue sorted by ${key}`);
  }
});

$('copy-code').addEventListener('click', async () => {
  if (await copyText(code, `Room code ${code} copied`)) noteShare('code');
});

$('copy-link').addEventListener('click', async () => {
  if (await copyText(currentUrl(), 'Link copied')) noteShare('link');
});

const lanInvite = () => (lanOrigin ? `${lanOrigin}/r/${code}` : null);
$('copy-invite').addEventListener('click', async () => {
  const message = inviteMessage(anonymous ? 'Anonymous' : store.device.nickname, currentUrl(), code, lanInvite());
  if (await copyText(message, 'Invite message copied')) noteShare('link');
});

$('native-share').addEventListener('click', async () => {
  const message = inviteMessage(anonymous ? 'Anonymous' : store.device.nickname, currentUrl(), code, lanInvite());
  if (!canNativeShare()) {
    if (await copyText(message, 'Invite copied — no share sheet here')) noteShare('link');
    return;
  }
  try {
    await navigator.share({ title: 'ListenTogether', text: message, url: currentUrl() });
    noteShare('native');
  } catch (error) {
    if (error?.name !== 'AbortError') toast('Share cancelled');
  }
});

$('new-room').addEventListener('click', () => {
  window.location.href = `/r/${randomCode()}`;
});

$('leave-room').addEventListener('click', () => {
  window.location.href = '/';
});

$('join-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const target = normaliseCode($('join-code').value);
  const error = $('join-error');
  if (!target) {
    error.textContent = 'Room codes are six letters and digits, with no I, O, 0 or 1.';
    error.hidden = false;
    return;
  }
  error.hidden = true;
  window.location.href = `/r/${target}`;
});

$('join-code').addEventListener('input', (event) => {
  event.target.value = event.target.value.toUpperCase();
  $('join-error').hidden = true;
});

$('lan-switch').addEventListener('click', () => {
  preferLan = !preferLan;
  renderShare();
  renderNetwork();
  toast(preferLan ? 'Link uses the network address' : 'Link uses loopback');
});

$('clear-history').addEventListener('click', () => {
  store = save(storage, clearShares(store));
  renderHistory();
  renderCache();
  toast('History cleared');
});

$('friend-form').addEventListener('submit', addFriendFromForm);

$('output-select').addEventListener('change', (event) => {
  const from = store.output?.preset || 'wired';
  const to = event.target.value;
  // Remember this output's volume and tone, then restore the next one's if it has any.
  const profiles = { ...store.profiles, [from]: { volume: settings().volume, bands: equalizer() } };
  store = save(storage, { ...store, profiles });
  updateOutput({ preset: to, customMs: store.output?.customMs ?? 0 });
  const next = profiles[to];
  if (next) {
    store = save(storage, setEqualizer(setSettings(store, { volume: next.volume }), { bands: next.bands }));
    $('volume').value = String(next.volume);
    applyVolume();
    applyEq();
    renderEq();
    toast(`${to} profile restored`);
  }
});

$('output-custom').addEventListener('input', (event) => {
  updateOutput({ preset: 'custom', customMs: Number(event.target.value) });
});

$('sink-refresh').addEventListener('click', async () => {
  $('sink-refresh').textContent = 'Finding…';
  $('sink-refresh').disabled = true;
  await listOutputs({ requestNames: true });
  $('sink-refresh').textContent = 'Find devices';
  $('sink-refresh').disabled = false;
});

$('sink-select').addEventListener('change', async (event) => {
  const deviceId = event.target.value;
  rememberSink(deviceId);
  if (!ctx) {
    toast(deviceId ? 'Output remembered for playback' : 'System output selected');
    return;
  }
  ensureAudio();
  const ok = await applySink(deviceId);
  if (!ok) toast('This browser cannot switch output — choose it in the system');
  else toast(deviceId ? 'Output device selected' : 'System output selected');
});

$('calib-start').addEventListener('click', startCalibration);
$('calib-tap').addEventListener('click', () => {
  buzz();
  tapCalibration();
});
$('calib-apply').addEventListener('click', applyCalibration);
$('test-tone').addEventListener('click', testTone);

EQ_FREQUENCIES.forEach((frequency, index) => {
  $(`eq-${frequency}`).addEventListener('input', (event) => {
    const bands = [...equalizer()];
    bands[index] = Number(event.target.value);
    updateEq(bands);
  });
});
$('eq-preset').addEventListener('change', (event) => updateEq(EQ_PRESETS[event.target.value]));
$('eq-reset').addEventListener('click', () => {
  updateEq(EQ_PRESETS.flat);
  toast('Tone reset');
});
$('use-measured').addEventListener('click', () => {
  const measured = measuredNow();
  if (measured == null) return;
  updateOutput({ preset: 'custom', customMs: measured });
  toast(`Output delay set to the measured ${measured} ms`);
});
function testSide(pan) {
  ensureAudio();
  const osc = ctx.createOscillator();
  const panner = ctx.createStereoPanner();
  const envelope = ctx.createGain();
  const t = ctx.currentTime;
  osc.frequency.value = 660;
  panner.pan.value = pan;
  envelope.gain.setValueAtTime(0.0001, t);
  envelope.gain.exponentialRampToValueAtTime(0.3, t + 0.02);
  envelope.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
  osc.connect(envelope).connect(panner).connect(gain);
  osc.start(t);
  osc.stop(t + 0.65);
}
$('lr-left').addEventListener('click', () => testSide(-1));
$('lr-right').addEventListener('click', () => testSide(1));
for (const [id, key] of [['fade-toggle', 'fade'], ['large-toggle', 'large'], ['contrast-toggle', 'contrast']]) {
  $(id).addEventListener('change', (event) => setPref(key, event.target.checked));
}
$('theme-cycle').addEventListener('click', () => {
  setPref('theme', nextTheme(prefs().theme));
  waveId = null;
  toast(`Theme: ${THEME_NAMES[prefs().theme]}`);
});
for (const id of ['lock-toggle', 'listen-toggle']) {
  $(id).addEventListener('change', () => {
    send({ type: 'policy', locked: $('lock-toggle').checked, listen_only: $('listen-toggle').checked });
  });
}
$('ab-loop').addEventListener('click', () => {
  abLoop = nextLoop(abLoop, currentPosition());
  renderLoop();
});
for (const [key, label] of Object.entries(REACTIONS)) {
  const button = document.createElement('button');
  button.className = 'chip';
  button.textContent = label;
  button.addEventListener('click', () => {
  buzz();
  send({ type: 'react', emoji: key });
});
  $('react-bar').append(button);
}
$('toast').addEventListener('click', runUndo);
$('seekbar').addEventListener('pointermove', (event) => {
  const duration = durationMs();
  if (duration <= 0) return;
  const box = event.currentTarget.getBoundingClientRect();
  const x = Math.min(Math.max(0, event.clientX - box.left), box.width);
  const tip = $('seek-hover');
  tip.hidden = false;
  tip.style.left = `${x}px`;
  tip.textContent = formatTime((x / box.width) * duration);
});
$('seekbar').addEventListener('pointerleave', () => {
  $('seek-hover').hidden = true;
});
$('folder-open').addEventListener('click', () => $('folder-input').click());
$('folder-input').addEventListener('change', (event) => {
  addFiles([...event.target.files].filter(isAudioFile));
  event.target.value = '';
});
$('import-data').addEventListener('click', () => $('import-file').click());
$('import-file').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  if (file.size > 1_000_000) {
    toast('Import failed: file is too large');
    return;
  }
  const result = parseImport(await file.text());
  if (!result.ok) {
    toast(`Import failed: ${result.error}`);
    return;
  }
  if (!window.confirm('Replace the local data on this device with this file?')) return;
  save(storage, { ...result.store, queue: result.library });
  window.location.reload(); // load() re-validates every field on the way back in
});
$('net-download').addEventListener('click', () => {
  const lines = (id) => (anonymous ? [] : [...$(id).children].map((line) => line.textContent));
  downloadText(`listentogether-diagnostics-${code}.json`, JSON.stringify({
    at: new Date().toISOString(),
    network: lastNetwork || networkSummary(),
    selfCheck: lastSelfCheck,
    networkLog: lines('net-log'),
    syncLog: lines('log'),
  }, null, 2));
});

$('mono-toggle').addEventListener('change', (event) => setPref('mono', event.target.checked));
$('media-session-toggle').addEventListener('change', (event) => setPref('mediaSession', event.target.checked));
$('reduce-motion-toggle').addEventListener('change', (event) => setPref('reduceMotion', event.target.checked));
$('wakelock-toggle').addEventListener('change', (event) => {
  setPref('wakeLock', event.target.checked);
  syncWakeLock();
});

$('play').addEventListener('click', () => {
  buzz();
  togglePlay();
});
$('prev').addEventListener('click', () => advance(-1));
$('next').addEventListener('click', () => advance(1));
$('stop').addEventListener('click', stopPlayback);
$('sleep').addEventListener('click', cycleSleep);
$('rewind').addEventListener('click', () => seekTo(currentPosition() - SEEK_STEP_MS));
$('forward').addEventListener('click', () => seekTo(currentPosition() + SEEK_STEP_MS));

$('seekbar').addEventListener('input', (event) => {
  dragging = true;
  const duration = durationMs();
  $('elapsed').textContent = formatTime((Number(event.target.value) / 1000) * duration);
});

function commitSeek() {
  if (!dragging) return;
  dragging = false;
  const duration = durationMs();
  if (duration <= 0) return;
  seekTo((Number($('seekbar').value) / 1000) * duration);
}
$('seekbar').addEventListener('change', commitSeek);
$('seekbar').addEventListener('pointerup', commitSeek);

$('repeat').addEventListener('click', () => {
  const next = cycleRepeat(settings().repeat);
  store = save(storage, setSettings(store, { repeat: next }));
  renderTrack();
  toast(repeatLabel(next));
});

$('shuffle').addEventListener('click', () => {
  const next = !settings().shuffle;
  store = save(storage, setSettings(store, { shuffle: next }));
  renderTrack();
  toast(next ? 'Shuffle on' : 'Shuffle off');
});

$('volume').addEventListener('input', (event) => {
  store = save(storage, setSettings(store, { volume: Number(event.target.value) }));
  applyVolume();
});

$('mute').addEventListener('click', () => {
  const muted = $('mute').getAttribute('aria-pressed') === 'true';
  $('mute').setAttribute('aria-pressed', String(!muted));
  applyVolume();
});

$('open-files').addEventListener('click', () => $('file-input').click());
$('library-open').addEventListener('click', () => $('file-input').click());
$('missing-open').addEventListener('click', () => $('file-input').click());
$('missing-fetch').addEventListener('click', async () => {
  const holder = fileHolder();
  if (holder && roomTrack()) (await getTransfer()).request(holder.member_id, roomTrack().id);
});
$('open-library').addEventListener('click', () => setTab('library'));
$('file-input').addEventListener('change', (event) => {
  addFiles(event.target.files);
  event.target.value = '';
});

function wireDrop(element) {
  for (const type of ['dragenter', 'dragover']) {
    element.addEventListener(type, (event) => {
      event.preventDefault();
      element.classList.add('active');
    });
  }
  for (const type of ['dragleave', 'drop']) {
    element.addEventListener(type, (event) => {
      event.preventDefault();
      element.classList.remove('active');
    });
  }
  element.addEventListener('drop', (event) => addFiles(event.dataTransfer?.files));
}
wireDrop($('library-drop'));
document.addEventListener('dragover', (event) => event.preventDefault());
document.addEventListener('dragenter', (event) => {
  if (event.dataTransfer?.types?.includes('Files')) $('drop-overlay').hidden = false;
});
document.addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) $('drop-overlay').hidden = true;
});
document.addEventListener('drop', () => {
  $('drop-overlay').hidden = true;
}, true);
document.addEventListener('drop', (event) => {
  if (event.target.closest?.('#drop, #library-drop')) return;
  event.preventDefault();
  addFiles(event.dataTransfer?.files);
});

$('skew').addEventListener('input', (event) => {
  $('skew-val').textContent = `${event.target.value} ms`;
  if (state?.playback.status === 'playing' && audioReady) schedule(state);
});

$('log-clear').addEventListener('click', () => {
  $('log').textContent = '';
});

$('net-check').addEventListener('click', async () => {
  toast('Checking network…');
  await refreshNetwork();
  toast('Network checked');
});

$('net-copy').addEventListener('click', async () => {
  const summary = lastNetwork || networkSummary();
  const lines = Object.entries(summary).map(([key, value]) => `${key}: ${value}`);
  if (lastSelfCheck.length > 0) {
    lines.push('', 'self-check:');
    for (const entry of lastSelfCheck) {
      lines.push(`  ${entry.name}: ${entry.ok ? 'pass' : 'fail'}${entry.detail ? ` (${entry.detail})` : ''}`);
    }
  }
  if (await copyText(`ListenTogether diagnostics\n${lines.join('\n')}`, 'Diagnostics copied')) netLog('diagnostics copied');
});

$('net-selfcheck').addEventListener('click', async () => {
  const button = $('net-selfcheck');
  button.disabled = true;
  toast('Running self-check…');
  await runSelfCheck();
  button.disabled = false;
});

$('net-open-lan').addEventListener('click', async () => {
  if (!lanOrigin) await refreshNetwork();
  if (!lanOrigin) {
    toast('No LAN address reported');
    return;
  }
  window.open(`${lanOrigin}/r/${code}`, '_blank', 'noopener');
});

$('net-reconnect').addEventListener('click', () => {
  reconnectAttempts = 0;
  connect();
  toast('Reconnecting…');
});

$('settings-clear-history').addEventListener('click', () => {
  store = save(storage, clearShares(store));
  renderHistory();
  renderCache();
  toast('History cleared');
});

$('clear-sessions').addEventListener('click', () => {
  store = save(storage, clearSessions(store));
  sessionStartedAt = null;
  renderSessions();
  renderCache();
  toast('Sessions cleared');
});

$('clear-cache').addEventListener('click', clearAudioCache);

$('clear-all').addEventListener('click', () => {
  if (!window.confirm('Reset all local data on this device? This cannot be undone.')) return;
  try {
    storage?.removeItem(STORAGE_KEY);
  } catch {
    // Private mode: reload still gives a clean in-memory state.
  }
  window.location.reload();
});

$('anon-toggle').addEventListener('change', (event) => setAnonymousMode(event.target.checked));
$('reset-identity').addEventListener('click', resetIdentity);
$('export-data').addEventListener('click', exportData);

$('nickname').addEventListener('change', (event) => {
  if (anonymous) {
    event.target.value = store.device.nickname;
    return;
  }
  const name = event.target.value.trim();
  if (!name) {
    event.target.value = store.device.nickname;
    return;
  }
  store = save(storage, rememberDevice(store, { nickname: name, at: Date.now() }));
  event.target.value = store.device.nickname;
  send({ type: 'hello', nickname: store.device.nickname });
  renderIdentity();
  toast('Nickname updated');
});

function openShortcuts() {
  const dialog = $('shortcuts');
  if (typeof dialog.showModal === 'function') {
    if (!dialog.open) dialog.showModal();
  } else {
    dialog.setAttribute('open', '');
  }
}

$('shortcuts-open').addEventListener('click', openShortcuts);
$('shortcuts-close').addEventListener('click', () => $('shortcuts').close());
$('shortcuts').addEventListener('click', (event) => {
  if (event.target === $('shortcuts')) $('shortcuts').close();
});

// Keyboard transport, the way desktop players behave: space and arrows. Ignored while typing.
const openPalette = initPalette($('palette'), $('palette-input'), $('palette-list'), () => [
  ...TABS.map((tab) => ({ label: `Go to ${tab}`, run: () => setTab(tab, { focus: true }) })),
  ...[...document.querySelectorAll('[data-sub]')].map((button) => {
    const tab = button.closest('[data-subtabs]').dataset.subtabs;
    return { label: `Go to ${tab} › ${button.textContent}`, run: () => setTab(`${tab}/${button.dataset.sub}`) };
  }),
  { label: 'Play or pause', run: togglePlay },
  { label: 'Next track', run: () => advance(1) },
  { label: 'Open files', run: () => $('file-input').click() },
  { label: 'Copy invite link', run: () => $('copy-link').click() },
  { label: 'New room', run: () => $('new-room').click() },
  { label: anonymous ? 'Turn anonymous mode off' : 'Turn anonymous mode on', run: () => setAnonymousMode(!anonymous) },
  { label: 'Cycle theme', run: () => $('theme-cycle').click() },
  { label: 'Keyboard shortcuts', run: openShortcuts },
  ...library.map((track) => ({ label: `Play ${track.title}`, run: () => playTrack(track) })),
]);

document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    openPalette();
    return;
  }
  const target = event.target;
  if (target.closest?.('input, select, textarea')) return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  // Let a focused button keep its native Space/Enter activation.
  if (target.closest?.('button') && (event.code === 'Space' || event.key === 'Enter')) return;
  const key = event.key.toLowerCase();
  if (event.key === '?') {
    event.preventDefault();
    openShortcuts();
  } else if (event.code === 'Space' || key === 'k') {
    event.preventDefault();
    togglePlay();
  } else if (event.key === 'ArrowRight') {
    event.preventDefault();
    seekTo(currentPosition() + FINE_SEEK_MS);
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    seekTo(currentPosition() - FINE_SEEK_MS);
  } else if (key === 'm') {
    event.preventDefault();
    $('mute').click();
  } else if (key === 's') {
    event.preventDefault();
    $('shuffle').click();
  } else if (key === 'r') {
    event.preventDefault();
    $('repeat').click();
  } else if (key === 'u') {
    runUndo();
  }
});

window.addEventListener('online', () => {
  netLog('browser online');
  reconnectAttempts = 0;
  if (!socket || socket.readyState === WebSocket.CLOSED) connect();
  refreshNetwork();
});
window.addEventListener('offline', () => {
  netLog('browser offline');
  setConnection('offline', 'offline');
  refreshNetwork();
});

for (const button of document.querySelectorAll('[data-theme-pick]')) {
  button.addEventListener('click', () => setPref('theme', button.dataset.themePick));
}
window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', renderPrefs);

$('yt-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const { linkToId } = await import('/embeds.js');
  const id = linkToId($('yt-input').value);
  if (!id) {
    toast('Paste a YouTube, YouTube Music or SoundCloud link');
    return;
  }
  if (controlsLocked()) {
    toast('Listen-only room: the host controls playback');
    return;
  }
  ensureAudio();
  send({ type: 'load_track', id, title: 'Streaming', duration_ms: 0 });
  send({ type: 'seek', position_ms: 0 });
  send({ type: 'play' });
  $('yt-input').value = '';
  toast('Playing for everyone in the room');
});
// The first tap anywhere starts audio (phones refuse sound until the person touches the page).
for (const type of ['pointerdown', 'keydown']) {
  document.addEventListener(type, () => {
    if (!audioReady) ensureAudio();
  }, { capture: true, passive: true });
}
setInterval(() => isYt(roomTrack()) && syncYt(), 1_000);

$('crossfade').addEventListener('change', (event) => setPref('crossfade', Number(event.target.value)));

$('tab-more').addEventListener('click', () => $('more-sheet').showModal());
$('more-close').addEventListener('click', () => $('more-sheet').close());
for (const button of document.querySelectorAll('[data-go]')) {
  button.addEventListener('click', () => {
    $('more-sheet').close();
    setTab(button.dataset.go);
  });
}

$('onboard-done').addEventListener('click', () => setPref('onboarded', true));
for (const button of document.querySelectorAll('[data-step]')) {
  button.addEventListener('click', () => {
    const step = button.dataset.step;
    if (step === 'open') $('file-input').click();
    else if (step === 'invite') setTab('room/invite');
    else {
      setPref('onboarded', true);
      ensureAudio();
      togglePlay();
    }
  });
}

// Mini player gestures: swipe left/right for next/previous, up to open the full player.
let swipeFrom = null;
$('mini').addEventListener('pointerdown', (event) => {
  if (!event.target.closest('input, button')) swipeFrom = { x: event.clientX, y: event.clientY };
});
$('mini').addEventListener('pointerup', (event) => {
  if (!swipeFrom) return;
  const dx = event.clientX - swipeFrom.x;
  const dy = event.clientY - swipeFrom.y;
  swipeFrom = null;
  if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) {
    buzz();
    advance(dx < 0 ? 1 : -1);
  } else if (dy < -40 || (Math.abs(dx) < 8 && Math.abs(dy) < 8)) {
    setTab('player');
  }
});

// ---------------------------------------------------------------- boot

$('nickname').value = store.device.nickname;
$('device-label').textContent = store.device.id;
$('device-label').title = store.device.id;
$('native-share').hidden = !canNativeShare();
$('skew-val').textContent = `${$('skew').value} ms`;
$('file-input').accept = ACCEPT;
$('volume').value = String(settings().volume);

renderIdentity();
renderOutput();
renderEq();
renderPrefs();
renderShare();
renderHistory();
renderRooms();
renderFriends();
renderPeople();
renderPlaylist();
renderTrack();
renderSessions();
renderCache();
renderDeviceInfo();
renderNetwork();
listOutputs();
setTickRate(500);
installMediaSession();
initSubtabs((tab) => setTab(tab));
setTab(location.hash || 'player', { replace: false });
renderHost();
renderLoop();
setSleep(prefs().sleepMinutes);

// Tabs share one storage area. Without this, a tab opened before a friend was added can write
// its stale copy back and erase that friend and the share history.
window.addEventListener('storage', () => {
  store = load(storage);
  if (!store.device) store = rememberDevice(store);
  if (!store.output) store = setOutput(store, {});
  save(storage, store);
  renderOutput();
  renderEq();
  renderPrefs();
  renderFriends();
  renderHistory();
  renderRooms();
  renderSessions();
  renderCache();
  renderIdentity();
  renderTrack();
  $('volume').value = String(settings().volume);
  applyVolume();
  log('local state refreshed from another tab');
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    tick();
    // Background tabs miss their retry timers; come back online at once instead.
    if (!socketClosed && (!socket || socket.readyState === WebSocket.CLOSED)) {
      reconnectAttempts = 0;
      connect();
    }
    if (prefs().wakeLock) syncWakeLock();
    if (activeTab === 'network') refreshNetwork();
  }
});

discoverLan();
refreshNetwork();
connect();
setInterval(ping, 1_000);
// Self-report for the room's presence line; only sent when it changes.
setInterval(() => {
  // Auto output: re-read the live delay; the drift loop absorbs the change.
  if (store.output?.preset === 'auto') measuredNow();
  const track = roomTrack();
  const report = { type: 'status', drift_ms: lastDrift, has_track: !track || isYt(track) || buffers.has(track.id), output: store.output?.preset || 'wired' };
  const key = JSON.stringify(report);
  if (key !== lastStatus && socket?.readyState === WebSocket.OPEN) {
    lastStatus = key;
    send(report);
  }
}, 3_000);
if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('/sw.js').catch(() => log('offline shell unavailable', true));
}

window.addEventListener('beforeunload', () => {
  endSession();
  socketClosed = true;
  socket?.close();
});
