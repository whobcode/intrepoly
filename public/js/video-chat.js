// Table video chat, through Cloudflare's Realtime media server (the "SFU").
//
// Each player has up to two connections to it: one that sends their camera and mic, and one
// that receives everyone else's. The game socket only carries who has a camera on:
//   we send   video-join, video-publish { sessionId, tracks }, video-leave
//   we hear   VIDEO_PEERS { peers } (full list), VIDEO_PEER_ON { peer }, VIDEO_PEER_OFF { peerId }

import { send } from './api.js';

// Tiles are small, so a modest picture keeps 8-player tables smooth.
const CAMERA = { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 20, max: 30 }, facingMode: 'user' };
const MIC = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
const MAX_VIDEO_BITRATE = 600_000;
const CONNECT_TIMEOUT_MS = 15_000;
const MAX_PULL_TRIES = 5;
const MAX_RECONNECTS = 3;

let run = 0;              // bumped on every start/stop, so work left over from an earlier call can tell it is stale
let active = false;       // in the video chat (starting counts)
let reconnects = 0;
let notice = '';          // shown under the Video heading while in the chat
let localStream = null;
let screenStream = null;
let publisher = null;     // { pc, sessionId, videoSender }
let receiver = null;      // { pc, sessionId }
let receiveQueue = Promise.resolve(); // the media server allows one change at a time per connection
const peers = new Map();  // peerId -> { peerId, name, sessionId, tracks, have:Set, mids:[], stream, tries }

const $ = (id) => document.getElementById(id);

// ---------- Media server ----------

async function sfu(path, method, body) {
  const res = await fetch(`/api/sfu/session/${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.errorCode) {
    throw new Error(data.details?.errorDescription || data.errorDescription || data.error || `HTTP ${res.status}`);
  }
  return data;
}

async function newConnection() {
  let iceServers = [];
  try {
    const res = await fetch('/api/turn/credentials');
    if (res.ok) iceServers = [].concat((await res.json()).iceServers || []);
  } catch {}
  if (!iceServers.length) iceServers = [{ urls: 'stun:stun.cloudflare.com:3478' }];
  return new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' });
}

/** Waits for network candidates to be gathered, but not for long: slow ones aren't needed. */
function gathered(pc, ms = 1500) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((done) => {
    const timer = setTimeout(done, ms);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') { clearTimeout(timer); done(); }
    });
  });
}

function connected(pc) {
  if (pc.connectionState === 'connected') return Promise.resolve();
  return new Promise((ok, fail) => {
    const timer = setTimeout(() => fail(new Error('The video connection timed out.')), CONNECT_TIMEOUT_MS);
    pc.addEventListener('connectionstatechange', () => {
      if (pc.connectionState === 'connected') { clearTimeout(timer); ok(); }
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        clearTimeout(timer);
        fail(new Error('The video connection failed.'));
      }
    });
  });
}

const description = (pc) => ({ type: pc.localDescription.type, sdp: pc.localDescription.sdp });

/** Sends our camera and mic to the media server, then tells the table where to find them. */
async function publish(stream, mine) {
  const pc = await newConnection();
  if (mine !== run) return pc.close();
  publisher = { pc, sessionId: null, videoSender: null };

  const transceivers = stream.getTracks().map((track) => pc.addTransceiver(track, {
    direction: 'sendonly',
    ...(track.kind === 'video' ? { sendEncodings: [{ maxBitrate: MAX_VIDEO_BITRATE }] } : {}),
  }));
  await pc.setLocalDescription(await pc.createOffer());
  await gathered(pc);

  const { sessionId } = await sfu('new', 'POST');
  const tracks = transceivers.map((t) => ({
    location: 'local',
    mid: t.mid,
    trackName: t.sender.track.kind === 'video' ? 'camera' : 'mic',
  }));
  const data = await sfu(`${sessionId}/tracks/new`, 'POST', { sessionDescription: description(pc), tracks });
  const bad = (data.tracks || []).find((t) => t.errorCode);
  if (bad) throw new Error(bad.errorDescription || bad.errorCode);
  if (mine !== run) return;
  await pc.setRemoteDescription(data.sessionDescription);
  await connected(pc);
  if (mine !== run) return;

  publisher.sessionId = sessionId;
  publisher.videoSender = transceivers.find((t) => t.sender.track?.kind === 'video')?.sender || null;
  pc.addEventListener('connectionstatechange', () => {
    if (pc.connectionState === 'failed' && mine === run) reconnect();
  });
  send('video-publish', { sessionId, tracks: tracks.map((t) => t.trackName) });
}

function pull(peer) {
  const mine = run;
  receiveQueue = receiveQueue.then(() => pullNow(peer, mine)).catch((err) => {
    console.warn(`Video: couldn't get ${peer.name}'s feed yet:`, err?.message || err);
    retryPull(peer, mine);
  });
}

function retryPull(peer, mine) {
  if (mine !== run || peers.get(peer.peerId) !== peer) return;
  if (++peer.tries >= MAX_PULL_TRIES) {
    if (!peer.have.size) { notice = `Couldn't load ${peer.name}'s video. Leave and join again to retry.`; updateUi(); }
    return;
  }
  setTimeout(() => { if (mine === run && peers.get(peer.peerId) === peer) pull(peer); }, 1000 * peer.tries);
}

async function pullNow(peer, mine) {
  const stale = () => mine !== run || peers.get(peer.peerId) !== peer;
  const wanted = peer.tracks.filter((t) => !peer.have.has(t));
  if (stale() || !wanted.length) return;

  if (!receiver) {
    const pc = await newConnection();
    const { sessionId } = await sfu('new', 'POST');
    if (stale()) return pc.close();
    receiver = { pc, sessionId };
    pc.addEventListener('connectionstatechange', () => {
      if (pc.connectionState === 'failed' && receiver?.pc === pc) { dropReceiver(); pullEveryone(); }
    });
  }
  const { pc, sessionId } = receiver;

  const data = await sfu(`${sessionId}/tracks/new`, 'POST', {
    tracks: wanted.map((trackName) => ({ location: 'remote', sessionId: peer.sessionId, trackName })),
  });
  if (data.requiresImmediateRenegotiation) {
    try {
      await pc.setRemoteDescription(data.sessionDescription);
      await pc.setLocalDescription(await pc.createAnswer());
      await gathered(pc);
      await sfu(`${sessionId}/renegotiate`, 'PUT', { sessionDescription: description(pc) });
    } catch (err) {
      // Half-finished setup can't be resumed: start the receiving side over.
      if (receiver?.pc === pc) { dropReceiver(); pullEveryone(peer); }
      throw err;
    }
  }

  const arrived = (data.tracks || []).map((t, i) => ({ ...t, trackName: t.trackName || wanted[i] })).filter((t) => t.mid && !t.errorCode);
  if (stale()) {
    if (mine === run && arrived.length) closeMids(sessionId, arrived.map((t) => t.mid));
    return;
  }
  for (const t of arrived) {
    const track = pc.getTransceivers().find((x) => x.mid === t.mid)?.receiver.track;
    if (!track) continue;
    peer.stream.addTrack(track);
    peer.have.add(t.trackName);
    peer.mids.push(t.mid);
  }
  if (peer.have.size) showPeer(peer);
  // A camera that is still connecting isn't available yet; ask again shortly.
  if (peer.have.size < peer.tracks.length) retryPull(peer, mine);
}

function closeMids(sessionId, mids) {
  receiveQueue = receiveQueue
    .then(() => sfu(`${sessionId}/tracks/close`, 'PUT', { tracks: mids.map((mid) => ({ mid })), force: true }))
    .catch(() => {});
}

function forgetMedia(peer) {
  peer.stream = new MediaStream();
  peer.have.clear();
  peer.mids = [];
  removeTiles(peer.peerId);
}

function dropReceiver() {
  receiver?.pc.close();
  receiver = null;
  for (const peer of peers.values()) forgetMedia(peer);
}

function pullEveryone(except) {
  for (const peer of peers.values()) if (peer !== except) pull(peer);
}

// ---------- Who is on video ----------

/** Handles VIDEO_* messages from the game socket. */
export function handleVideoMessage({ type, payload }) {
  if (type === 'VIDEO_PEERS') {
    const current = new Set(payload.peers.map((p) => p.peerId));
    for (const id of [...peers.keys()]) if (!current.has(id)) removePeer(id);
    payload.peers.forEach(addPeer);
  } else if (type === 'VIDEO_PEER_ON') {
    addPeer(payload);
  } else if (type === 'VIDEO_PEER_OFF') {
    removePeer(payload.peerId);
  }
  updateUi();
}

function addPeer({ peerId, name, sessionId, tracks }) {
  if (peers.get(peerId)?.sessionId === sessionId) return;
  removePeer(peerId);
  const peer = { peerId, name, sessionId, tracks, have: new Set(), mids: [], stream: new MediaStream(), tries: 0 };
  peers.set(peerId, peer);
  if (active) pull(peer);
}

function removePeer(peerId) {
  const peer = peers.get(peerId);
  if (!peer) return;
  peers.delete(peerId);
  removeTiles(peerId);
  if (receiver && peer.mids.length) closeMids(receiver.sessionId, peer.mids);
}

// ---------- Joining and leaving ----------

export function isVideoChatActive() {
  return active;
}

export async function toggleVideo() {
  if (active) stopVideo();
  else await startVideo();
}

/** Camera and mic if possible, otherwise whichever one works. Null means watch only. */
async function getMedia() {
  for (const want of [{ video: CAMERA, audio: MIC }, { video: CAMERA }, { audio: MIC }]) {
    try {
      return await navigator.mediaDevices.getUserMedia(want);
    } catch (err) {
      console.warn('Video: could not open', Object.keys(want).join(' + '), err);
      if (err?.name === 'NotAllowedError') {
        notice = "Your camera is blocked, so you're only watching. Allow it in your browser's site settings to be seen.";
        return null;
      }
    }
  }
  notice = "No camera or mic found, so you're only watching.";
  return null;
}

async function startVideo() {
  const mine = ++run;
  active = true;
  reconnects = 0;
  notice = 'Starting your camera…';
  updateUi();

  const stream = await getMedia();
  if (mine !== run) { stream?.getTracks().forEach((t) => t.stop()); return; }
  localStream = stream;
  if (stream) {
    showTile('local', 'You', stream, true);
    notice = 'Connecting…';
  }
  updateUi();
  await connectAll(mine);
}

async function connectAll(mine) {
  send('video-join'); // the reply lists everyone who already has a camera on
  for (const peer of peers.values()) { peer.tries = 0; pull(peer); }
  if (!localStream) return;
  try {
    await publish(localStream, mine);
    if (mine === run) notice = '';
  } catch (err) {
    if (mine !== run) return;
    console.error('Video: could not send your camera:', err);
    publisher?.pc.close();
    publisher = null;
    notice = `Others can't see you: ${err?.message || 'the connection failed.'} Leave and join again to retry.`;
  }
  updateUi();
}

function closeConnections() {
  publisher?.pc.close();
  publisher = null;
  dropReceiver();
  receiveQueue = Promise.resolve();
}

function reconnect() {
  if (!active || reconnects++ >= MAX_RECONNECTS) {
    notice = 'The video connection dropped. Leave and join again.';
    updateUi();
    return;
  }
  const mine = ++run;
  notice = 'Reconnecting…';
  updateUi();
  closeConnections();
  connectAll(mine);
}

/** The game connection came back: the server forgot our camera, so send it again. */
export function resumeVideo() {
  if (!active) return;
  reconnects = 0;
  reconnect();
}

function stopVideo() {
  run++;
  active = false;
  notice = '';
  send('video-leave');
  closeConnections();
  for (const stream of [localStream, screenStream]) stream?.getTracks().forEach((t) => t.stop());
  localStream = screenStream = null;
  removeTiles('local');
  updateUi();
}

// ---------- Mic, camera, screen ----------

const micTrack = () => localStream?.getAudioTracks()[0];
const cameraTrack = () => localStream?.getVideoTracks()[0];

function toggleTrack(track) {
  if (track) track.enabled = !track.enabled;
  updateUi();
}

async function toggleScreenShare() {
  if (screenStream) return stopScreenShare();
  const sender = publisher?.videoSender;
  if (!sender) return;
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    if (publisher?.videoSender !== sender) { stream.getTracks().forEach((t) => t.stop()); return; }
    screenStream = stream;
    const track = stream.getVideoTracks()[0];
    track.onended = stopScreenShare;
    await sender.replaceTrack(track);
    showTile('local', 'You', stream, true);
  } catch (err) {
    if (err?.name !== 'NotAllowedError') alert(`Could not share your screen: ${err?.message || err}`);
  }
  updateUi();
}

function stopScreenShare() {
  if (!screenStream) return;
  screenStream.getTracks().forEach((t) => t.stop());
  screenStream = null;
  publisher?.videoSender?.replaceTrack(cameraTrack() || null).catch(() => {});
  if (localStream) showTile('local', 'You', localStream, true);
  updateUi();
}

// ---------- Screen ----------

function showPeer(peer) {
  showTile(peer.peerId, peer.name, peer.stream, false);
}

/** One tile in the floating panel and one under the log. Only the first plays sound. */
function showTile(id, name, stream, muted) {
  putTile($('video-grid'), `video-${id}`, 'video-wrapper', 'video-label', name, stream, muted);
  putTile($('sidebar-video-grid'), `sidebar-video-${id}`, 'sidebar-video-thumb', 'sidebar-video-label', name, stream, true);
}

function putTile(grid, id, className, labelClass, name, stream, muted) {
  if (!grid) return;
  let tile = $(id);
  if (!tile) {
    tile = document.createElement('div');
    tile.id = id;
    tile.className = className;
    const video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    const label = document.createElement('div');
    label.className = labelClass;
    tile.append(video, label);
    grid.append(tile);
  }
  const video = tile.querySelector('video');
  video.muted = muted;
  tile.lastElementChild.textContent = name;
  if (video.srcObject !== stream) video.srcObject = stream;
  video.play().catch((err) => {
    // Browsers may refuse sound until the player touches the page.
    if (err?.name === 'NotAllowedError') document.addEventListener('click', () => video.play().catch(() => {}), { once: true });
  });
}

function removeTiles(id) {
  $(`video-${id}`)?.remove();
  $(`sidebar-video-${id}`)?.remove();
}

function hintText() {
  if (active) return notice || (peers.size ? '' : 'Nobody else is on video yet.');
  const names = [...peers.values()].map((p) => p.name);
  if (!names.length) return '';
  const who = names.length > 2 ? `${names.length} players` : names.join(' and ');
  return `${who} ${names.length > 1 ? 'are' : 'is'} on video. Press Join to see them.`;
}

function updateUi() {
  const panel = $('video-panel');
  if (panel) panel.style.display = active ? 'block' : 'none';

  const hint = $('video-hint');
  if (hint) { hint.textContent = hintText(); hint.hidden = !hint.textContent; }

  const join = $('sidebar-join-video-btn');
  if (join) join.textContent = active ? 'Leave' : 'Join';

  const set = (id, text, enabled, style) => {
    const b = $(id);
    if (!b) return;
    b.textContent = text;
    b.disabled = !enabled;
    b.className = `btn-video ${style}`.trim();
  };
  const mic = micTrack();
  const camera = cameraTrack();
  set('toggle-video-btn', active ? 'Leave video' : 'Join video', true, active ? 'active' : '');
  set('toggle-audio-btn', mic && !mic.enabled ? 'Unmute mic' : 'Mute mic', !!mic, mic && !mic.enabled ? 'danger' : '');
  set('toggle-camera-btn', camera && !camera.enabled ? 'Camera on' : 'Camera off', !!camera, camera && !camera.enabled ? 'danger' : '');
  set('share-screen-btn', screenStream ? 'Stop sharing' : 'Share screen', !!publisher?.videoSender, screenStream ? 'active' : '');
}

export function initVideoChat() {
  const on = (id, fn) => $(id)?.addEventListener('click', fn);
  on('sidebar-join-video-btn', toggleVideo);
  on('toggle-video-btn', toggleVideo);
  on('toggle-audio-btn', () => toggleTrack(micTrack()));
  on('toggle-camera-btn', () => toggleTrack(cameraTrack()));
  on('share-screen-btn', toggleScreenShare);
}
