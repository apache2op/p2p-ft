export const APP_CONFIG = {
  appName: 'p2p direct',
  version: 2,

  // Room identity
  roomPrefix: 'p2p-v2-',
  codeLength: 6,
  keyBytes: 16,
  qrErrorCorrection: 'M',

  // Limits
  maxReceivers: 10,
  maxActiveTransfers: 4,
  maxFileSize: 5 * 1024 * 1024 * 1024, // 5 GB
  maxPackageSize: 5 * 1024 * 1024 * 1024, // 5 GB
  maxFilesPerPackage: 1000,
  memoryFallbackLimit: 1 * 1024 * 1024 * 1024, // 1 GB
  maxNameLength: 200,
  maxReceiverNameLength: 40,

  // Transfer
  chunkSize: 64 * 1024,
  highWaterMark: 4 * 1024 * 1024,
  lowWaterMark: 1 * 1024 * 1024,
  bufferWaitTimeoutMs: 30000,
  ackBytes: 1024 * 1024,
  ackIntervalMs: 500,
  maxControlLength: 32768,

  // Timeouts
  peerOpenTimeoutMs: 25000,
  connectTimeoutMs: 30000,
  authTimeoutMs: 15000,
  offerTimeoutMs: 120000,
  completeTimeoutMs: 120000,
  reconnectMaxAttempts: 8,
  reconnectBaseDelayMs: 1000,
  reconnectMaxDelayMs: 15000,
  reconnectGraceMs: 12000,
  heartbeatIntervalMs: 4000,
  heartbeatTimeoutMs: 12000,
  senderHeartbeatTimeoutMs: 15000,
  receiverDisconnectTtlMs: 30000,
  resumeHoldMs: 5 * 60 * 1000,

  // OPFS
  opfsPrefix: 'p2p-drop-',

  // Relay / ICE configuration.
  //
  // Direct WebRTC fails on many mobile and corporate networks (symmetric NAT,
  // UDP blocking, CGNAT). A TURN relay is required for those networks.
  //
  // This repo deploys through GitHub Actions, which generates a short-lived
  // Turnix credential file (`./turn-credentials.json`) at deploy time. Add the
  // Turnix project API token as the `TURNIX_API_TOKEN` repository secret; the
  // token itself is never committed.
  //
  // For a Worker-hosted broker instead, set `credentialsUrl` to the Worker URL.
  // You can also paste a static `iceServers` array from any TURN provider.
  turn: {
    credentialsUrl: './turn-credentials.json',
    iceServers: [],
    stunServers: [
      'stun:stun.l.google.com:19302',
      'stun:stun.cloudflare.com:3478',
    ],
    // PeerJS's shared public TURN is best-effort only. It is often
    // rate-limited or blocked on port 3478.
    fallbackIceServers: [
      {
        urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'],
        username: 'peerjs',
        credential: 'peerjsp',
      },
    ],
  },

  // PeerJS options. Leave host/port/path unset for the public PeerJS cloud.
  // For a self-hosted PeerServer, set host/port/path/secure here.
  peer: {
    debug: 0,
  },
};

export const PROTOCOL_VERSION = 2;
