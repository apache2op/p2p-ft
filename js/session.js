import { APP_CONFIG, PROTOCOL_VERSION } from './config.js';
import { buildPeerOptions, loadIceServers } from './turn.js';
import {
  createId,
  detectReceiveCapabilities,
  hmacProof,
  isValidCode,
  normalizeReceiverName,
  proofsMatch,
  randomHex,
  randomToken,
} from './utils.js';

export class SessionError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SessionError';
    this.code = code;
  }
}

const PEER_ERROR_MESSAGES = {
  'browser-incompatible': 'This browser does not support WebRTC data channels.',
  'invalid-id': 'The room code is invalid. Please try again.',
  'unavailable-id': 'That room code is already in use. Please try again.',
  'peer-unavailable': 'Room not found or already closed. Check the code.',
  network: 'Cannot reach the signaling server.',
  'server-error': 'The signaling server returned an error. Please try again.',
  'socket-error': 'The signaling connection failed. Please try again.',
  'socket-closed': 'The signaling connection closed. Please try again.',
  'ssl-unavailable': 'A secure connection to the signaling server could not be established.',
  webrtc: 'WebRTC negotiation failed. Please try again.',
  'negotiation-failed': 'Could not connect. Try another network or a relay.',
  'connection-closed': 'The connection was closed.',
  disconnected: 'Disconnected from the signaling server.',
};

function normalizePeerError(error) {
  if (error instanceof SessionError) return error;
  const code = error?.type || 'unknown';
  return new SessionError(code, PEER_ERROR_MESSAGES[code] || error?.message || 'An unexpected signaling error occurred.');
}

function getPeerClass() {
  const PeerClass = globalThis.Peer;
  if (typeof PeerClass !== 'function') {
    throw new SessionError('peerjs-missing', 'PeerJS failed to load. Refresh the page and try again.');
  }
  return PeerClass;
}

function isValidToken(value) {
  return typeof value === 'string' && value.length >= 8 && value.length <= 160;
}

function sanitizeCapabilities(value) {
  const source = value && typeof value === 'object' ? value : {};
  const maxBytes = Number(source.maxBytes);
  return {
    disk: Boolean(source.disk),
    opfs: Boolean(source.opfs),
    maxBytes: Number.isSafeInteger(maxBytes)
      ? Math.max(0, Math.min(maxBytes, APP_CONFIG.maxFileSize))
      : APP_CONFIG.memoryFallbackLimit,
  };
}

function normalizeResume(value) {
  if (!value || typeof value !== 'object') return null;
  const jobId = typeof value.jobId === 'string' && value.jobId.length <= 160 ? value.jobId : null;
  const written = Number(value.written);
  if (!jobId || !Number.isSafeInteger(written) || written < 0) return null;
  return { jobId, written };
}

function parseControl(data) {
  if (typeof data !== 'string' || data.length > APP_CONFIG.maxControlLength) return null;
  try {
    const message = JSON.parse(data);
    if (!message || typeof message !== 'object' || typeof message.type !== 'string') return null;
    if (message.v !== undefined && message.v !== PROTOCOL_VERSION) return null;
    return message;
  } catch {
    return null;
  }
}

/**
 * Sender-side room: one PeerJS ID, up to 10 approved receivers, multiple
 * concurrent data connections. Each receiver is identified by a random token
 * that survives reconnects.
 */
export class SenderRoom {
  constructor({ code, key, handlers = {} }) {
    this.code = code;
    this.key = key;
    this.roomId = APP_CONFIG.roomPrefix + code;
    this.handlers = handlers;
    this.peer = null;
    this.connections = new Map();
    this.receivers = new Map();
    this.blockedTokens = new Set();
    this.locked = false;
    this.destroyed = false;
    this.peerOptions = null;
    this.relayStatus = null;
    this._signalingTimer = null;
    this._signalingAttempts = 0;
    this._watchdogTimer = null;
  }

  async start() {
    const relay = await loadIceServers();
    if (this.destroyed) throw new SessionError('canceled', 'Canceled.');
    this.relayStatus = relay;
    this.peerOptions = buildPeerOptions(relay.iceServers);
    this.handlers.onRelayStatus?.(relay);
    await this._createPeer();
    this._startReceiverWatchdog();
    return this;
  }

  _createPeer() {
    return new Promise((resolve, reject) => {
      let PeerClass;
      try {
        PeerClass = getPeerClass();
      } catch (error) {
        reject(error);
        return;
      }
      let peer;
      try {
        peer = new PeerClass(this.roomId, this.peerOptions || APP_CONFIG.peer);
      } catch (error) {
        reject(new SessionError('peer-init', error?.message || 'Could not initialize PeerJS.'));
        return;
      }
      this.peer = peer;
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          peer.destroy();
        } catch {
          // ignore
        }
        reject(new SessionError('timeout', 'Timed out connecting to the signaling server.'));
      }, APP_CONFIG.peerOpenTimeoutMs);

      peer.on('open', () => {
        if (this.destroyed) return;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this._signalingAttempts = 0;
          this.handlers.onSignaling?.('online');
          resolve();
          return;
        }
        this._signalingAttempts = 0;
        this.handlers.onSignaling?.('online');
      });

      peer.on('connection', (conn) => this._handleIncomingConnection(conn));

      peer.on('error', (error) => {
        const normalized = normalizePeerError(error);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          try {
            peer.destroy();
          } catch {
            // ignore
          }
          this.peer = null;
          reject(normalized);
          return;
        }
        if (normalized.code === 'peer-unavailable') {
          this.handlers.onError?.(normalized);
          return;
        }
        this.handlers.onError?.(normalized);
      });

      peer.on('disconnected', () => {
        if (this.destroyed) return;
        this.handlers.onSignaling?.('offline');
        this._scheduleSignalingReconnect();
      });

      peer.on('close', () => {
        if (this.destroyed) return;
        this.handlers.onSignaling?.('closed');
      });
    });
  }

  _scheduleSignalingReconnect() {
    if (this.destroyed || this._signalingTimer) return;
    if (!this.peer || this.peer.destroyed) {
      this.handlers.onError?.(new SessionError('network', 'The signaling connection was lost. Please start over.'));
      return;
    }
    if (this._signalingAttempts >= APP_CONFIG.reconnectMaxAttempts) {
      this.handlers.onError?.(new SessionError('network', 'Could not reconnect to the signaling server. Please start over.'));
      return;
    }
    const delay = Math.min(
      APP_CONFIG.reconnectBaseDelayMs * 2 ** this._signalingAttempts,
      APP_CONFIG.reconnectMaxDelayMs,
    );
    this._signalingAttempts += 1;
    this._signalingTimer = setTimeout(() => {
      this._signalingTimer = null;
      if (this.destroyed || !this.peer || this.peer.destroyed) return;
      try {
        this.peer.reconnect();
      } catch {
        this._scheduleSignalingReconnect();
      }
    }, delay);
  }

  _startReceiverWatchdog() {
    if (this._watchdogTimer) return;
    this._watchdogTimer = setInterval(() => {
      if (this.destroyed) return;
      const now = Date.now();
      for (const receiver of this.receivers.values()) {
        if (receiver.status !== 'approved' || receiver.dc?.readyState !== 'open') continue;
        if (receiver.lastSeenAt && now - receiver.lastSeenAt > APP_CONFIG.senderHeartbeatTimeoutMs) {
          const entry = this.connections.get(receiver.connId);
          if (entry) this._closeEntry(entry, 'heartbeat-timeout');
          continue;
        }
        this._sendConnectionMessage(receiver.conn, {
          v: PROTOCOL_VERSION,
          type: 'ping',
          t: now,
        });
      }
    }, APP_CONFIG.heartbeatIntervalMs);
  }

  _handleIncomingConnection(conn) {
    if (this.destroyed) {
      try {
        conn.close();
      } catch {
        // ignore
      }
      return;
    }

    const maxRawConnections = APP_CONFIG.maxReceivers + 2;
    if (this.connections.size >= maxRawConnections) {
      conn.on('open', () => {
        this._sendConnectionMessage(conn, {
          v: PROTOCOL_VERSION,
          type: 'room-full',
          message: `This room is full (${APP_CONFIG.maxReceivers} receivers).`,
        });
        setTimeout(() => conn.close(), 150);
      });
      return;
    }

    const entry = {
      id: createId(),
      conn,
      dc: null,
      token: null,
      challenge: randomHex(32),
      openedAt: Date.now(),
      authTimer: null,
      closed: false,
    };
    this.connections.set(entry.id, entry);

    conn.on('open', () => {
      if (this.destroyed || entry.closed) return;
      entry.dc = conn.dataChannel;
      if (!entry.dc) {
        this._closeEntry(entry, 'no-datachannel');
        return;
      }
      entry.dc.binaryType = 'arraybuffer';
      entry.dc.bufferedAmountLowThreshold = APP_CONFIG.lowWaterMark;
      this._sendConnectionMessage(entry.conn, {
        v: PROTOCOL_VERSION,
        type: 'challenge',
        nonce: entry.challenge,
      });
      entry.authTimer = setTimeout(() => {
        if (entry.token) return;
        this._closeEntry(entry, 'auth-timeout');
      }, APP_CONFIG.authTimeoutMs);
    });

    conn.on('data', (data) => {
      if (typeof data !== 'string') return;
      const message = parseControl(data);
      if (!message) return;
      const receiver = entry.token ? this.receivers.get(entry.token) : null;
      if (receiver?.status === 'approved') receiver.lastSeenAt = Date.now();
      if (message.type === 'hello') {
        void this._handleHello(entry, message);
        return;
      }
      if (entry.token && this.receivers.get(entry.token)?.status === 'approved') {
        if (message.type === 'ping') {
          this._sendConnectionMessage(entry.conn, {
            v: PROTOCOL_VERSION,
            type: 'pong',
            t: message.t,
          });
          return;
        }
        if (message.type === 'pong') return;
        if (message.type === 'leave') {
          this._handleLeave(entry);
          return;
        }
        if (message.type === 'rename') {
          this._handleRename(entry, message);
          return;
        }
        this.handlers.onData?.(entry.token, data);
      }
    });

    conn.on('close', () => this._handleConnectionClosed(entry));
    conn.on('error', () => this._handleConnectionClosed(entry));
  }

  async _handleHello(entry, message) {
    if (this.destroyed || entry.closed) return;
    if (!isValidToken(message.sessionToken)) {
      this._declineEntry(entry, 'Invalid session.');
      return;
    }
    if (entry.authTimer) {
      clearTimeout(entry.authTimer);
      entry.authTimer = null;
    }

    const token = message.sessionToken;
    const existing = this.receivers.get(token);
    if (existing?.blocked || this.blockedTokens.has(token)) {
      this._declineEntry(entry, 'This receiver was removed from the room.');
      return;
    }

    const name = normalizeReceiverName(message.name);
    const capabilities = sanitizeCapabilities(message.capabilities);
    const resume = normalizeResume(message.resume);
    const wasApproved = Boolean(existing && (existing.status === 'approved' || existing.status === 'disconnected'));

    if (entry.token && entry.token !== token) {
      this._declineEntry(entry, 'This connection is already authenticated.');
      return;
    }

    if (!existing && this.receivers.size >= APP_CONFIG.maxReceivers) {
      this._sendConnectionMessage(entry.conn, {
        v: PROTOCOL_VERSION,
        type: 'room-full',
        message: `This room is full (${APP_CONFIG.maxReceivers} receivers).`,
      });
      setTimeout(() => this._closeEntry(entry, 'room-full'), 150);
      return;
    }

    if (this.locked && !existing) {
      this._sendConnectionMessage(entry.conn, {
        v: PROTOCOL_VERSION,
        type: 'room-locked',
        message: 'Room locked by the sender.',
      });
      setTimeout(() => this._closeEntry(entry, 'room-locked'), 150);
      return;
    }

    let authenticated = false;
    if (typeof message.proof === 'string' && message.proof.length > 0) {
      const expected = await hmacProof(this.key, entry.challenge);
      authenticated = proofsMatch(message.proof, expected);
      if (!authenticated) {
        this._declineEntry(entry, 'Invalid room key. Ask the sender for a new QR code.');
        return;
      }
    }

    if (existing) {
      this._clearReceiverRemoval(existing);
      if (existing.conn && existing.conn !== entry.conn) {
        try {
          existing.conn.close();
        } catch {
          // ignore
        }
      }
      existing.conn = entry.conn;
      existing.dc = entry.dc;
      existing.connId = entry.id;
      existing.name = name;
      existing.capabilities = capabilities;
      existing.authenticated = existing.authenticated || authenticated;
      existing.status = wasApproved || authenticated ? 'approved' : 'pending';
      existing.lastResume = resume;
      existing.lastSeenAt = Date.now();
    } else {
      const receiver = {
        token,
        connId: entry.id,
        conn: entry.conn,
        dc: entry.dc,
        name,
        capabilities,
        authenticated,
        status: authenticated ? 'approved' : 'pending',
        blocked: false,
        joinedAt: Date.now(),
        lastSeenAt: Date.now(),
        lastResume: resume,
      };
      this.receivers.set(token, receiver);
    }

    entry.token = token;
    const receiver = this.receivers.get(token);

    if (receiver.status === 'pending') {
      this.handlers.onReceiverPending?.(this._snapshot(receiver));
      return;
    }

    this._sendApproved(receiver, resume);
    this.handlers.onReceiverApproved?.(this._snapshot(receiver), resume);
  }

  _handleLeave(entry) {
    if (this.destroyed || entry.closed) return;
    const receiver = this.receivers.get(entry.token);
    if (!receiver) return;
    const name = receiver.name;
    this._clearReceiverRemoval(receiver);
    this.receivers.delete(receiver.token);
    this._closeEntry(entry, 'left');
    this.handlers.onReceiverRemoved?.(receiver.token, `${name} left the room.`);
  }

  _clearReceiverRemoval(receiver) {
    if (!receiver?.removeTimer) return;
    clearTimeout(receiver.removeTimer);
    receiver.removeTimer = null;
  }

  _handleRename(entry, message) {
    if (this.destroyed || entry.closed) return;
    const receiver = this.receivers.get(entry.token);
    if (!receiver || receiver.status !== 'approved') return;
    const name = normalizeReceiverName(message.name);
    if (name === receiver.name) return;
    receiver.name = name;
    this._sendConnectionMessage(receiver.conn, {
      v: PROTOCOL_VERSION,
      type: 'name-updated',
      name,
    });
    this.handlers.onReceiverRenamed?.(this._snapshot(receiver));
  }

  _sendApproved(receiver, resume = null) {
    this._sendConnectionMessage(receiver.conn, {
      v: PROTOCOL_VERSION,
      type: 'approved',
      token: receiver.token,
      name: receiver.name,
      locked: this.locked,
      resume: resume || null,
    });
  }

  _snapshot(receiver) {
    return {
      token: receiver.token,
      name: receiver.name,
      status: receiver.status,
      authenticated: receiver.authenticated,
      capabilities: receiver.capabilities,
      connected: receiver.status === 'approved' && receiver.dc?.readyState === 'open',
      lastResume: receiver.lastResume,
    };
  }

  approve(token) {
    const receiver = this.receivers.get(token);
    if (!receiver || receiver.status !== 'pending') return;
    receiver.status = 'approved';
    receiver.lastSeenAt = Date.now();
    this._sendApproved(receiver, receiver.lastResume);
    this.handlers.onReceiverApproved?.(this._snapshot(receiver), receiver.lastResume);
  }

  decline(token, reason = 'The sender declined the connection.') {
    const receiver = this.receivers.get(token);
    if (!receiver) return;
    this._clearReceiverRemoval(receiver);
    receiver.blocked = true;
    this.blockedTokens.add(token);
    this._sendConnectionMessage(receiver.conn, {
      v: PROTOCOL_VERSION,
      type: 'declined',
      message: String(reason).slice(0, 300),
    });
    setTimeout(() => {
      try {
        receiver.conn?.close();
      } catch {
        // ignore
      }
    }, 150);
    this.receivers.delete(token);
    this.handlers.onReceiverRemoved?.(token, reason);
  }

  revoke(token, reason = 'The sender removed this receiver.') {
    const receiver = this.receivers.get(token);
    if (!receiver) return;
    this._clearReceiverRemoval(receiver);
    receiver.blocked = true;
    this.blockedTokens.add(token);
    this._sendConnectionMessage(receiver.conn, {
      v: PROTOCOL_VERSION,
      type: 'revoked',
      message: String(reason).slice(0, 300),
    });
    setTimeout(() => {
      try {
        receiver.conn?.close();
      } catch {
        // ignore
      }
    }, 150);
    this.receivers.delete(token);
    this.handlers.onReceiverRemoved?.(token, reason);
  }

  setLocked(locked) {
    this.locked = Boolean(locked);
    const message = this.locked
      ? 'The sender locked the room.'
      : 'The sender unlocked the room.';
    for (const receiver of this.receivers.values()) {
      if (receiver.status !== 'approved' || !receiver.conn) continue;
      this._sendConnectionMessage(receiver.conn, {
        v: PROTOCOL_VERSION,
        type: 'room-lock-state',
        locked: this.locked,
        message,
      });
    }
    this.handlers.onLockChanged?.(this.locked);
    return this.locked;
  }

  send(token, data) {
    const receiver = this.receivers.get(token);
    if (!receiver || receiver.status !== 'approved') {
      throw new SessionError('not-approved', 'The receiver is not connected.');
    }
    if (!receiver.dc || receiver.dc.readyState !== 'open') {
      throw new SessionError('not-open', 'The receiver connection is not open.');
    }
    receiver.dc.send(data);
  }

  sendControl(token, message) {
    this.send(token, JSON.stringify(message));
  }

  getReceivers() {
    return Array.from(this.receivers.values(), (receiver) => this._snapshot(receiver));
  }

  getPending() {
    return this.getReceivers().filter((receiver) => receiver.status === 'pending');
  }

  getApproved() {
    return this.getReceivers().filter((receiver) => receiver.status === 'approved');
  }

  getDataChannel(token) {
    const receiver = this.receivers.get(token);
    if (!receiver || receiver.status !== 'approved') return null;
    return receiver.dc?.readyState === 'open' ? receiver.dc : null;
  }

  _handleConnectionClosed(entry) {
    if (entry.closed) return;
    entry.closed = true;
    if (entry.authTimer) {
      clearTimeout(entry.authTimer);
      entry.authTimer = null;
    }
    this.connections.delete(entry.id);
    if (!entry.token) return;
    const receiver = this.receivers.get(entry.token);
    if (!receiver || receiver.connId !== entry.id) return;
    if (receiver.status === 'pending') {
      this.receivers.delete(entry.token);
      this.handlers.onReceiverRemoved?.(entry.token, 'Disconnected before approval.');
      return;
    }
    receiver.status = 'disconnected';
    receiver.conn = null;
    receiver.dc = null;
    this._clearReceiverRemoval(receiver);
    const timer = setTimeout(() => {
      if (this.destroyed) return;
      const current = this.receivers.get(receiver.token);
      if (!current || current.status !== 'disconnected' || current.removeTimer !== timer) return;
      current.removeTimer = null;
      this.receivers.delete(current.token);
      this.handlers.onReceiverRemoved?.(current.token, `${current.name} did not reconnect.`);
    }, APP_CONFIG.receiverDisconnectTtlMs);
    receiver.removeTimer = timer;
    this.handlers.onReceiverDisconnected?.(this._snapshot(receiver));
  }

  _closeEntry(entry, reason) {
    if (entry.closed) return;
    this._handleConnectionClosed(entry);
    try {
      entry.conn?.close();
    } catch {
      // ignore
    }
  }

  _declineEntry(entry, message) {
    this._sendConnectionMessage(entry.conn, {
      v: PROTOCOL_VERSION,
      type: 'declined',
      message,
    });
    setTimeout(() => this._closeEntry(entry, 'declined'), 150);
  }

  _sendConnectionMessage(conn, message) {
    try {
      conn.send(JSON.stringify(message));
    } catch {
      // The connection may not be open; the close handler will clean up.
    }
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this._signalingTimer) {
      clearTimeout(this._signalingTimer);
      this._signalingTimer = null;
    }
    if (this._watchdogTimer) {
      clearInterval(this._watchdogTimer);
      this._watchdogTimer = null;
    }
    for (const receiver of this.receivers.values()) {
      this._clearReceiverRemoval(receiver);
      if (!receiver.conn) continue;
      this._sendConnectionMessage(receiver.conn, {
        v: PROTOCOL_VERSION,
        type: 'room-closed',
        message: 'Room closed. Ask for a new room.',
      });
    }
    for (const entry of this.connections.values()) {
      entry.closed = true;
      if (entry.authTimer) clearTimeout(entry.authTimer);
      // Give the room-closed message a moment to reach the receivers before
      // the data channels and signaling peer go away.
      setTimeout(() => {
        try {
          entry.conn?.close();
        } catch {
          // ignore
        }
      }, 120);
    }
    this.connections.clear();
    this.receivers.clear();
    const peer = this.peer;
    this.peer = null;
    setTimeout(() => {
      try {
        peer?.destroy();
      } catch {
        // ignore
      }
    }, 220);
  }
}

/**
 * Receiver-side link to a sender room. It authenticates with the QR secret when
 * available, waits for approval, and reconnects automatically after a drop.
 */
export class ReceiverLink {
  constructor({ code, key, name, handlers = {} }) {
    if (!isValidCode(code)) throw new SessionError('invalid-code', 'Enter a valid room code.');
    this.code = code;
    this.key = key || null;
    this.name = normalizeReceiverName(name);
    this.handlers = handlers;
    this.roomId = APP_CONFIG.roomPrefix + code;
    this.sessionToken = randomToken();
    this.peer = null;
    this.conn = null;
    this.dc = null;
    this.challenge = null;
    this.status = 'idle';
    this.destroyed = false;
    this.fatal = false;
    this.approved = false;
    this.peerOptions = null;
    this.relayStatus = null;
    this.reconnectAttempts = 0;
    this._reconnectTimer = null;
    this._challengeTimer = null;
    this._connectTimer = null;
    this._signalingTimer = null;
    this._connecting = false;
    this._peerGoneStrikes = 0;
    this._roomGoneTimer = null;
    this._heartbeatTimer = null;
    this._lastInboundAt = 0;
    this._lastHeartbeatCheck = 0;
  }

  async start() {
    const relay = await loadIceServers();
    if (this.destroyed) throw new SessionError('canceled', 'Canceled.');
    this.relayStatus = relay;
    this.peerOptions = buildPeerOptions(relay.iceServers);
    this.handlers.onRelayStatus?.(relay);
    await this._connect({ initial: true });
    return this;
  }

  async _connect({ initial = false } = {}) {
    if (this.destroyed || this.fatal) return;
    if (this._connecting) return;
    this._connecting = true;
    this.status = initial ? 'connecting' : 'reconnecting';
    this.handlers.onStatus?.(this.status, { attempt: this.reconnectAttempts });

    this._cleanupPeer();

    try {
      const peer = await this._createPeer();
      if (this.destroyed || this.fatal) return;
      this.peer = peer;
      await this._openConnection(peer);
    } catch (error) {
      const normalized = normalizePeerError(error);
      this._connecting = false;
      if (initial && !this.approved) {
        this.status = 'error';
        this.handlers.onStatus?.('error', { error: normalized });
        throw normalized;
      }
      if (normalized.code === 'peer-unavailable') {
        this._handlePeerUnavailable(normalized);
        return;
      }
      if (normalized.code === 'network' || normalized.code === 'timeout') {
        this._scheduleReconnect(normalized);
        return;
      }
      this.status = 'error';
      this.handlers.onStatus?.('error', { error: normalized });
      return;
    }
    this._connecting = false;
  }

  _handlePeerUnavailable(error) {
    if (this.destroyed || this.fatal) return;
    // A missing PeerJS id is definitive: the sender's room no longer exists.
    // Allow one quick retry for a signaling blip, then report the room as closed
    // instead of looping through the full reconnect schedule.
    this._peerGoneStrikes += 1;
    if (this._peerGoneStrikes >= 2) {
      this._fatal(
        'Room closed or unavailable.',
        'room-closed',
      );
      return;
    }
    this._scheduleReconnect(error);
  }

  _createPeer() {
    return new Promise((resolve, reject) => {
      let PeerClass;
      try {
        PeerClass = getPeerClass();
      } catch (error) {
        reject(error);
        return;
      }
      let peer;
      try {
        peer = new PeerClass(this.peerOptions || APP_CONFIG.peer);
      } catch (error) {
        reject(new SessionError('peer-init', error?.message || 'Could not initialize PeerJS.'));
        return;
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          peer.destroy();
        } catch {
          // ignore
        }
        reject(new SessionError('timeout', 'Timed out connecting to the signaling server.'));
      }, APP_CONFIG.peerOpenTimeoutMs);

      peer.on('open', () => {
        if (this.destroyed) return;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(peer);
        }
        this.handlers.onSignaling?.('online');
      });

      peer.on('error', (error) => {
        const normalized = normalizePeerError(error);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          try {
            peer.destroy();
          } catch {
            // ignore
          }
          reject(normalized);
          return;
        }
        if (this.fatal || this.destroyed) return;
        if (this._pendingConnectReject) {
          this._pendingConnectReject(normalized);
          return;
        }
        if (normalized.code === 'peer-unavailable') {
          this._handlePeerUnavailable(normalized);
          return;
        }
        if (normalized.code === 'network' || normalized.code === 'server-error' || normalized.code === 'socket-error') {
          this.handlers.onSignaling?.('offline');
          this._scheduleSignalingReconnect();
          return;
        }
        this.handlers.onError?.(normalized);
      });

      peer.on('disconnected', () => {
        if (this.fatal || this.destroyed) return;
        this.handlers.onSignaling?.('offline');
        this._scheduleSignalingReconnect();
      });

      peer.on('close', () => {
        if (this.fatal || this.destroyed) return;
        this._scheduleReconnect(new SessionError('closed', 'The peer connection closed.'));
      });
    });
  }

  _openConnection(peer) {
    return new Promise((resolve, reject) => {
      let conn;
      try {
        conn = peer.connect(this.roomId, {
          reliable: true,
          serialization: 'raw',
          metadata: { role: 'receiver' },
        });
      } catch (error) {
        reject(normalizePeerError(error));
        return;
      }
      if (!conn) {
        reject(new SessionError('connection-failed', 'Could not create the data connection.'));
        return;
      }

      this.conn = conn;
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this._connectTimer = null;
        try {
          conn.close();
        } catch {
          // ignore
        }
        reject(new SessionError('timeout', 'Timed out connecting. Try another network.'));
      }, APP_CONFIG.connectTimeoutMs);
      this._connectTimer = timer;

      const finish = (error) => {
        if (settled) return;
        settled = true;
        this._pendingConnectReject = null;
        clearTimeout(timer);
        this._connectTimer = null;
        if (error) reject(error);
        else resolve();
      };
      this._pendingConnectReject = finish;

      conn.on('open', () => {
        if (this.destroyed || this.fatal) return;
        this.dc = conn.dataChannel;
        this.status = 'authenticating';
        this.handlers.onStatus?.('authenticating');
        this._waitForChallenge();
        finish(null);
      });

      conn.on('data', (data) => {
        void this._handleData(data).catch((error) => {
          if (this.fatal || this.destroyed) return;
          this.handlers.onError?.(normalizePeerError(error));
          this._handleConnectionClosed(error?.message || 'The handshake failed.');
        });
      });
      conn.on('close', () => this._handleConnectionClosed());
      conn.on('error', (error) => {
        if (!settled) finish(normalizePeerError(error));
        else this._handleConnectionClosed();
      });
    });
  }

  _waitForChallenge() {
    if (this._challengeTimer) clearTimeout(this._challengeTimer);
    this._challengeTimer = setTimeout(() => {
      if (this.status === 'authenticating') {
        this._handleConnectionClosed('The sender did not answer the handshake.');
      }
    }, APP_CONFIG.authTimeoutMs);
  }

  async _handleData(data) {
    if (this.destroyed) return;
    this._lastInboundAt = Date.now();
    if (typeof data === 'string') {
      const message = parseControl(data);
      if (!message) return;

      if (message.type === 'challenge') {
        await this._sendHello(message.nonce);
        return;
      }
      if (message.type === 'ping') {
        try {
          this.sendControl({ v: PROTOCOL_VERSION, type: 'pong', t: message.t });
        } catch {
          // The connection close path handles cleanup.
        }
        return;
      }
      if (message.type === 'pong') {
        return;
      }
      if (message.type === 'approved') {
        if (this._challengeTimer) clearTimeout(this._challengeTimer);
        this._challengeTimer = null;
        this.status = 'approved';
        this.approved = true;
        this.reconnectAttempts = 0;
        this._peerGoneStrikes = 0;
        if (this._roomGoneTimer) {
          clearTimeout(this._roomGoneTimer);
          this._roomGoneTimer = null;
        }
        if (this._reconnectTimer) {
          clearTimeout(this._reconnectTimer);
          this._reconnectTimer = null;
        }
        if (message.name) this.name = normalizeReceiverName(message.name);
        this._startHeartbeat();
        this.handlers.onApproved?.(message);
        return;
      }
      if (message.type === 'declined') {
        this._fatal(message.message || 'The sender declined the connection.', 'declined');
        return;
      }
      if (message.type === 'room-locked') {
        this._fatal(message.message || 'Room locked by the sender.', 'room-locked');
        return;
      }
      if (message.type === 'room-full') {
        this._fatal(message.message || 'This room is full.', 'room-full');
        return;
      }
      if (message.type === 'room-closed') {
        this._fatal(message.message || 'Room closed. Ask for a new room.', 'room-closed');
        return;
      }
      if (message.type === 'revoked') {
        this._fatal(message.message || 'The sender removed you from the room.', 'revoked');
        return;
      }
      if (message.type === 'name-updated') {
        this.name = normalizeReceiverName(message.name);
        this.handlers.onNameChanged?.(this.name);
        return;
      }
      if (message.type === 'room-lock-state') {
        this.handlers.onRoomLockChanged?.(Boolean(message.locked), message.message);
        return;
      }
      this.handlers.onData?.(data);
      return;
    }
    this.handlers.onData?.(data);
  }

  async _sendHello(nonce) {
    if (typeof nonce !== 'string' || nonce.length > 200) {
      this._fatal('The sender sent an invalid handshake.');
      return;
    }
    this.challenge = nonce;
    let proof = null;
    if (this.key) {
      try {
        proof = await hmacProof(this.key, nonce);
      } catch {
        this._fatal('The room key could not be verified.');
        return;
      }
    }
    let capabilities;
    try {
      capabilities = await detectReceiveCapabilities();
    } catch {
      capabilities = {
        mode: 'memory',
        disk: false,
        opfs: false,
        maxBytes: APP_CONFIG.memoryFallbackLimit,
      };
    }
    try {
      await this.handlers.prepareResume?.();
    } catch {
      // Resume preparation is best effort.
    }
    const resume = this.handlers.getResumeState?.() || null;
    this.sendControl({
      v: PROTOCOL_VERSION,
      type: 'hello',
      name: this.name,
      sessionToken: this.sessionToken,
      proof,
      capabilities,
      resume,
    });
    this.status = 'pending';
    this.handlers.onStatus?.('pending');
  }

  _handleConnectionClosed(reason = 'The connection closed.') {
    if (this.destroyed || this.fatal) return;
    this._stopHeartbeat();
    if (this._connectTimer) {
      clearTimeout(this._connectTimer);
      this._connectTimer = null;
    }
    if (this._challengeTimer) {
      clearTimeout(this._challengeTimer);
      this._challengeTimer = null;
    }
    this.dc = null;
    this.conn = null;
    if (this.status === 'approved' || this.approved) {
      this.status = 'reconnecting';
      this._startRoomGoneTimer();
      this.handlers.onDisconnected?.(reason);
    }
    this._scheduleReconnect(new SessionError('connection-closed', reason));
  }

  _startRoomGoneTimer() {
    if (this._roomGoneTimer || this.destroyed || this.fatal) return;
    this._roomGoneTimer = setTimeout(() => {
      this._roomGoneTimer = null;
      if (this.destroyed || this.fatal || this.status === 'approved') return;
      this._fatal(
        'Room closed or unreachable.',
        'room-closed',
      );
    }, APP_CONFIG.reconnectGraceMs);
  }

  _startHeartbeat() {
    this._stopHeartbeat();
    this._lastInboundAt = Date.now();
    this._lastHeartbeatCheck = Date.now();
    this._heartbeatTimer = setInterval(() => {
      if (this.destroyed || this.fatal || this.status !== 'approved') return;
      const now = Date.now();
      // Background tabs throttle timers. If this check ran much later than
      // expected, treat the gap as a pause rather than a dead sender.
      if (now - this._lastHeartbeatCheck > APP_CONFIG.heartbeatIntervalMs * 2.5) {
        this._lastInboundAt = now;
      }
      this._lastHeartbeatCheck = now;
      if (this.dc?.readyState === 'open') {
        try {
          this.sendControl({ v: PROTOCOL_VERSION, type: 'ping', t: now });
        } catch {
          // The close handler will take over.
        }
      }
      if (now - this._lastInboundAt > APP_CONFIG.heartbeatTimeoutMs) {
        this._handleConnectionClosed('The sender stopped responding.');
      }
    }, APP_CONFIG.heartbeatIntervalMs);
  }

  _stopHeartbeat() {
    if (!this._heartbeatTimer) return;
    clearInterval(this._heartbeatTimer);
    this._heartbeatTimer = null;
  }

  _scheduleReconnect(error) {
    if (this.destroyed || this.fatal || this._reconnectTimer) return;
    if (this.reconnectAttempts >= APP_CONFIG.reconnectMaxAttempts) {
      this.status = 'error';
      this.handlers.onStatus?.('error', { error });
      this.handlers.onReconnectFailed?.(error);
      return;
    }
    const delay = Math.min(
      APP_CONFIG.reconnectBaseDelayMs * 2 ** this.reconnectAttempts,
      APP_CONFIG.reconnectMaxDelayMs,
    );
    this.reconnectAttempts += 1;
    this.status = 'reconnecting';
    this.handlers.onStatus?.('reconnecting', { attempt: this.reconnectAttempts, delay });
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      void this._connect({ initial: false });
    }, delay);
  }

  _scheduleSignalingReconnect() {
    if (this.destroyed || this.fatal || this._signalingTimer) return;
    if (!this.peer || this.peer.destroyed) return;
    this._signalingTimer = setTimeout(() => {
      this._signalingTimer = null;
      if (this.destroyed || this.fatal || !this.peer || this.peer.destroyed) return;
      try {
        this.peer.reconnect();
      } catch {
        this._scheduleReconnect(new SessionError('network', 'The signaling connection was lost.'));
      }
    }, 1200);
  }

  _fatal(message, code = 'declined') {
    if (this.destroyed) return;
    this.fatal = true;
    this.status = 'error';
    this.handlers.onFatal?.(new SessionError(code, message));
    this.destroy();
  }

  send(data) {
    if (!this.dc || this.dc.readyState !== 'open') {
      throw new SessionError('not-open', 'The sender connection is not open.');
    }
    this.dc.send(data);
  }

  sendControl(message) {
    this.send(JSON.stringify(message));
  }

  setName(name) {
    const next = normalizeReceiverName(name);
    if (next === this.name) return next;
    this.name = next;
    if (this.status === 'approved' && this.dc?.readyState === 'open') {
      try {
        this.sendControl({ v: PROTOCOL_VERSION, type: 'rename', name: next });
      } catch {
        // The name is part of the next hello when the connection returns.
      }
    }
    return next;
  }

  notifyLeave(reason = 'The receiver left the room.') {
    if (this.destroyed || this.status !== 'approved' || this.dc?.readyState !== 'open') return;
    try {
      this.sendControl({ v: PROTOCOL_VERSION, type: 'leave', message: reason });
    } catch {
      // The sender will remove this receiver after the disconnect timeout.
    }
  }

  async leave(reason = 'The receiver left the room.') {
    if (this.destroyed) return;
    this.notifyLeave(reason);
    if (this.status === 'approved') {
      // Let the leave message flush before the data channel closes.
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    this.destroy();
  }

  reconnectNow() {
    if (this.destroyed || this.fatal) return;
    this.reconnectAttempts = 0;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    void this._connect({ initial: false });
  }

  _cleanupPeer() {
    this._pendingConnectReject = null;
    if (this._connectTimer) {
      clearTimeout(this._connectTimer);
      this._connectTimer = null;
    }
    if (this.conn) {
      try {
        this.conn.close();
      } catch {
        // ignore
      }
    }
    this.conn = null;
    this.dc = null;
    const peer = this.peer;
    this.peer = null;
    try {
      peer?.destroy();
    } catch {
      // ignore
    }
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this._reconnectTimer) clearTimeout(this._reconnectTimer);
    if (this._signalingTimer) clearTimeout(this._signalingTimer);
    if (this._challengeTimer) clearTimeout(this._challengeTimer);
    if (this._connectTimer) clearTimeout(this._connectTimer);
    if (this._roomGoneTimer) clearTimeout(this._roomGoneTimer);
    this._roomGoneTimer = null;
    this._stopHeartbeat();
    this._cleanupPeer();
    this.status = 'closed';
  }
}
