export const APP_CONFIG = {
  appName: 'P2P Drop',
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
  resumeHoldMs: 5 * 60 * 1000,

  // OPFS
  opfsPrefix: 'p2p-drop-',

  // Relay / ICE configuration.
  //
  // Direct WebRTC fails on many mobile and corporate networks (symmetric NAT,
  // UDP blocking, CGNAT). A TURN relay is required for those networks.
  //
  // Easiest production fix: create a free Metered TURN credential at
  // https://www.metered.ca/tools/openrelay and paste its credential-scoped
  // API URL here, for example:
  //
  //   credentialsUrl:
  //     'https://<your-app>.metered.live/api/v1/turn/credentials?apiKey=<key>',
  //
  // That API key only grants access to that one TURN credential. You can also
  // paste a static `iceServers` array from any TURN provider, or point
  // `credentialsUrl` at a small serverless endpoint that returns either an
  // array or `{ iceServers: [...] }`.
  //
  // Metered's Open Relay free tier includes 20 GB/month.
  turn: {
    credentialsUrl: '',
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
