// Device-to-device file transfer over a WebRTC data channel. The server only relays the
// handshake (`signal` messages); the audio goes straight between the two browsers.
// Loaded on demand: nobody pays for this code until a file is actually requested.

const CHUNK = 16 * 1024; // the size every browser accepts on a data channel
const HIGH_WATER = 4 * 1024 * 1024;
export const MAX_BYTES = 200 * 1024 * 1024;
// Public STUN lets devices on different networks find each other; on one Wi-Fi it is unused.
// shortcut: no TURN relay, so some strict mobile networks cannot connect; add one if users hit it.
const ICE = [{ urls: 'stun:stun.l.google.com:19302' }];

/**
 * `send(to, data)` relays a signal; `getFile(id)` returns a File this device has;
 * `allow(from, file)` resolves true to share; `onFile(file)` receives; `status(text)` reports.
 */
export function createTransfer({ send, getFile, allow, onFile, status }) {
  const peers = new Map();

  const open = (peer) => {
    const pc = new RTCPeerConnection({ iceServers: ICE });
    pc.onicecandidate = ({ candidate }) => candidate && send(peer, { k: 'ice', c: candidate.toJSON() });
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') status('Direct connection failed: open the file on this device instead');
      if (['failed', 'closed'].includes(pc.connectionState)) close(peer);
    };
    peers.set(peer, pc);
    return pc;
  };
  const close = (peer) => {
    peers.get(peer)?.close();
    peers.delete(peer);
  };

  async function share(peer, id) {
    const file = getFile(id);
    if (!file || file.size > MAX_BYTES || !(await allow(peer, file))) {
      send(peer, { k: 'no' });
      return;
    }
    const pc = open(peer);
    const channel = pc.createDataChannel('file');
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = HIGH_WATER / 4;
    channel.onopen = async () => {
      channel.send(JSON.stringify({ name: file.name, size: file.size, type: file.type }));
      for (let at = 0; at < file.size; at += CHUNK) {
        if (channel.bufferedAmount > HIGH_WATER) {
          await new Promise((resolve) => { channel.onbufferedamountlow = resolve; });
        }
        channel.send(await file.slice(at, at + CHUNK).arrayBuffer());
      }
      status(`Sent ${file.name}`);
    };
    await pc.setLocalDescription(await pc.createOffer());
    send(peer, { k: 'offer', sdp: pc.localDescription.sdp });
  }

  async function receive(peer, sdp) {
    const pc = open(peer);
    pc.ondatachannel = ({ channel }) => {
      channel.binaryType = 'arraybuffer';
      let meta = null;
      const parts = [];
      let got = 0;
      channel.onmessage = ({ data }) => {
        if (!meta) {
          meta = JSON.parse(data);
          if (!(meta.size > 0 && meta.size <= MAX_BYTES)) close(peer);
          return;
        }
        parts.push(data);
        got += data.byteLength;
        status(`Receiving ${meta.name} · ${Math.floor((got / meta.size) * 100)}%`);
        if (got >= meta.size) {
          onFile(new File(parts, String(meta.name).slice(0, 200), { type: meta.type || '' }));
          close(peer);
        }
      };
    };
    await pc.setRemoteDescription({ type: 'offer', sdp });
    await pc.setLocalDescription(await pc.createAnswer());
    send(peer, { k: 'answer', sdp: pc.localDescription.sdp });
  }

  return {
    request(peer, id) {
      status('Asking the room for the file…');
      send(peer, { k: 'want', id });
    },
    async handle(peer, data) {
      try {
        if (data?.k === 'want') await share(peer, String(data.id));
        else if (data?.k === 'offer') await receive(peer, String(data.sdp));
        else if (data?.k === 'answer') await peers.get(peer)?.setRemoteDescription({ type: 'answer', sdp: String(data.sdp) });
        else if (data?.k === 'ice') await peers.get(peer)?.addIceCandidate(data.c);
        else if (data?.k === 'no') status('They declined, or the file is too large to send');
      } catch (error) {
        status(`Transfer failed: ${error.message}`);
        close(peer);
      }
    },
  };
}
