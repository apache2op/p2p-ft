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

  // PeerJS options. Leave host/port/path unset for the public PeerJS cloud.
  // For a self-hosted PeerServer, set host/port/path/secure here.
  peer: {
    debug: 0,
  },
};

export const PROTOCOL_VERSION = 2;
