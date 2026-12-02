# P2P Drop — v2

A static, serverless file-transfer room. One sender shares a 6-digit code or QR code, up to **10 receivers** join, and files travel directly between browsers over WebRTC. Folders are packaged as ZIPs. Nothing is uploaded to an application server.

The app is plain HTML, CSS, and vanilla JavaScript. There is no build step and no runtime npm dependency. It is ready for GitHub Pages.

## v2 highlights

- **Drag and drop files or folders** — plus file/folder picker buttons for keyboard and mobile.
- **Automatic folder ZIPs** — folders and multi-file selections are packaged into a ZIP with nested paths.
- **Multiple packages** — a sender can queue several files/folders and send them independently.
- **1:N rooms** — up to 10 receivers, with a maximum of 4 active transfers.
- **Sender-controlled recipients** — select packages, select receivers, send. Different packages can go to different people.
- **Approval and room lock** — QR joins are authenticated with a private 128-bit room key; manual 6-digit joins wait for sender approval. Lock or unlock the room at any time; both sides get a themed prompt and the receiver sees a persistent locked badge.
- **Live receiver names** — receivers can rename themselves after joining, and the sender's receiver list updates immediately.
- **Closed-room detection** — leaving sends `room-closed` to connected receivers; a heartbeat and a bounded reconnect grace period report a vanished sender instead of reconnecting forever.
- **5 GB packages** — stream to disk on Chromium desktop, or spool into browser storage on phones. Browsers with neither use a 1 GB memory fallback.
- **Resume on reconnect** — if the data connection drops while both pages stay open, the sender resumes from the receiver's last durably written byte.
- **QR invite links** — the room key lives in the URL fragment, so it is not sent to the hosting server.
- **Landing interactions** — the room mockup and its “NO UPLOAD” sticker tilt together up to 10° in 3D, and a hollow neon-green arrow cursor expands over interactive elements.
- **Responsive editorial UI** — light/dark themes, readable type, large touch targets, reduced-motion support, and a scrollbar-free layout that still scrolls by wheel, touch, and keyboard.

## How it works

### Room and authentication

1. The sender creates a room and a 128-bit room key.
2. PeerJS registers the sender as `p2p-v2-<6-digit-code>`.
3. A QR invite contains `#code=<code>&key=<key>`.
4. Every receiver sends a `hello` with:
   - a stable per-page session token,
   - its display name,
   - capabilities (disk streaming, OPFS, maximum accepted package size),
   - an HMAC proof of the room key when it joined by QR,
   - optional resume state.
5. The sender auto-approves a valid QR proof. A manual 6-digit join goes to the approval list. A locked room rejects new receivers; already approved receivers can reconnect.
6. The sender can remove a receiver. Removed receiver tokens are blocked for the rest of the room.

The 6-digit code is a human-friendly room address, not a strong secret. QR/key joins get the stronger path; manual joins rely on sender approval and room lock.

### Packages, folders, and ZIPs

A **package** is one unit the sender sends:

- A single selected file is sent as-is.
- Multiple files or a folder are collected with relative paths and packaged into a ZIP.
- The ZIP is built **in OPFS** (origin-private file system) using the vendored `client-zip` library.
- ZIP entries use sanitized relative paths. Windows-reserved names and path traversal are handled.
- Empty folders from drag-and-drop are preserved as ZIP directory entries.
- Limits: **5 GB per package** and **1,000 files per ZIP**.
- OPFS quota is checked before building. Old session ZIPs are cleaned up after 24 hours and when a session leaves.

The receiver gets one file or one ZIP. It never receives an unpacked folder tree.

### 1:N scheduling

- Up to **10 approved receivers** can be connected.
- Up to **4 transfers** run at once; the rest are queued.
- Each receiver has at most one active transfer at a time.
- Sender progress is per job and uses receiver ACKs.
- A slow receiver does not block the other receivers.
- Sending a package to N receivers uploads it N times; the sender UI warns by showing per-receiver jobs.

### Transfer protocol

Control messages are JSON strings; file bytes are binary `ArrayBuffer` chunks.

| Direction | Message | Purpose |
| --- | --- | --- |
| Sender → Receiver | `challenge` | Random nonce for key authentication. |
| Receiver → Sender | `hello` | Session token, name, capabilities, HMAC proof, resume state. |
| Sender → Receiver | `approved` / `declined` / `room-locked` / `room-full` | Room admission. |
| Sender → Receiver | `offer` | Package name, size, MIME, ZIP metadata. |
| Receiver → Sender | `accept` / `decline` | Destination chosen and offset. |
| Sender → Receiver | `meta` | Start/resume a package at an absolute byte offset. |
| Sender → Receiver | binary chunks | 64 KB file data. |
| Sender → Receiver | `done` | All chunks queued. |
| Receiver → Sender | `ack` | `received` and durably `written` byte counts. |
| Receiver → Sender | `complete` / `error` / `cancel` | Finish, failure, or cancellation. |
| Sender → Receiver | `cancel` | Sender canceled a job. |

### Receiving and resume

The receiver has three writers:

- **DiskWriter** — uses the File System Access API (`showSaveFilePicker`) and streams chunks into the chosen file. This is the preferred 5 GB path on Chromium desktop.
- **OpfsWriter** — spools chunks into origin-private file system storage, then exposes the finished file as a download. Phones and browsers without the save picker use this path, so packages no longer have to fit in RAM. The offered limit is `min(5 GB, available storage quota)`.
- **MemoryWriter** — assembles a `Blob` in memory. This is the last-resort fallback when neither disk nor OPFS is available and is capped at 1 GB.

The sender list shows which mode each receiver negotiated (`Save to disk`, `Browser storage`, or `Browser memory`) and the advertised limit.

Chunks are buffered briefly (about 1 MB) and written sequentially. ACKs carry both the total received and the durably written offset. On a connection drop:

1. The receiver flushes, closes the file, and keeps the job/writer state.
2. The receiver reconnects to the same room with its stable session token and resume offset.
3. The sender matches the interrupted job and continues from that offset.
4. The receiver reopens the partial file, truncates to the offset, and continues.

Resume works while both pages remain open. A page reload loses the in-memory job state; reload resume is not part of v2.

### Live room updates

- **Rename** — an approved receiver can open **Edit name**, change the display name, and save. The receiver sends a `rename` control message; the sender updates the name in place and announces the change to assistive technology.
- **Lock / unlock** — the sender broadcasts `room-lock-state` to approved receivers. Both sides show a themed, auto-dismissing prompt, and the receiver room banner keeps a **Locked** badge while the room is locked.
- **Receiver list cleanup** - an approved receiver that clicks Leave sends a `leave` control message and is removed from the sender list immediately. The sender also pings each receiver; if a tab disappears without leaving, it is marked **Reconnecting…**, then removed after the disconnect TTL if it never returns.
- **Room closed** - leaving the sender room sends `room-closed` before the data channels close, so receivers get an immediate message. Receivers also send heartbeats; if the sender vanishes, a bounded grace period ends in "Room closed or unreachable" instead of infinite reconnecting.

### Backpressure

- Chunk size: 64 KB.
- Sender pauses above 4 MB buffered; resumes below 1 MB.
- `bufferedamountlow` is used instead of polling.
- A 30-second stall timeout protects against dead channels.
- Sender progress uses ACKs, not just bytes handed to the data channel.

## Browser support and limits

| Feature | Chromium desktop | Firefox / Safari | Mobile |
| --- | --- | --- | --- |
| 6-digit / QR room | Yes | Yes | Yes |
| Drag/drop | Yes | Yes | Picker fallback |
| Folder → ZIP in OPFS | Yes | OPFS support varies | OPFS support varies |
| Disk streaming | Yes | No reliable directory/file stream | Limited |
| 5 GB package | Yes, streamed to disk | Up to 5 GB when OPFS is available; otherwise 1 GB memory | Up to 5 GB when OPFS is available; otherwise 1 GB memory |
| Resume after reconnect | Yes | Yes | Yes |

Hard limits:

- 10 receivers per room.
- 4 active transfers.
- 5 GB per package.
- 1,000 files per ZIP.
- 1 GB in-memory fallback when neither disk nor OPFS is available.
- 1 file/ZIP delivered per package.

The 5 GB path depends on browser storage quota for the sender's OPFS ZIP and the receiver's disk or OPFS quota. The receiver limit shown in the sender list is the negotiated value; OPFS limits come from `navigator.storage.estimate()`.

## Security notes

- WebRTC data channels use DTLS in transit. The app does not add a separate end-to-end identity layer.
- The QR key is a 128-bit random value. It is placed in the URL **fragment**, which browsers do not send to GitHub Pages. The sender verifies an HMAC challenge before auto-approving.
- The 6-digit code has only one million combinations. Manual joins are not auto-approved; the sender must approve them. Lock the room when all expected receivers have joined.
- For stronger manual-entry security, use a self-hosted PeerServer with rate limiting and share the QR/link rather than the bare code.
- The receiver selects the save destination explicitly. A canceled transfer can leave a partial file at the destination; it is not silently overwritten.
- A TURN relay may carry encrypted WebRTC traffic when a direct route fails. It cannot read file contents but can observe connection metadata.
- There is no cryptographic file checksum in v2. Byte counts and ordered delivery are validated; compare a hash out of band for high-assurance transfers.

## Run locally

Serve the repository root over HTTP. Do not use `file://`.

```sh
python -m http.server 8080
```

Then open <http://localhost:8080> in two or more tabs.

Any static server works, for example:

```sh
npx serve .
```

`localhost` is a secure context. GitHub Pages provides HTTPS for real-device testing.

## Deploy to GitHub Pages

This project deploys with a GitHub Actions workflow so the Turnix API token can
stay in repository secrets instead of being committed.

1. Add a repository secret named `TURNIX_API_TOKEN` under **Settings → Secrets
   and variables → Actions → New repository secret**. Paste the Turnix project
   token there. Do not commit it to the repository.
2. In **Settings → Pages → Build and deployment**, set **Source** to
   **GitHub Actions**.
3. Push to `main`, or open **Actions → Deploy P2P Drop → Run workflow**.

The workflow builds `dist/`, generates a short-lived
`turn-credentials.json` with Turnix, and deploys the result. It refreshes the
credentials every 12 hours; the generated file is never committed.

All app paths are relative. No base-path configuration is needed.

## Configuration

Edit `js/config.js`:

| Setting | Default | Purpose |
| --- | --- | --- |
| `codeLength` | `6` | Manual room code length. |
| `keyBytes` | `16` | QR room-key size (128 bits). |
| `maxReceivers` | `10` | Approved/pending receiver cap. |
| `maxActiveTransfers` | `4` | Concurrent sender jobs. |
| `maxFileSize` / `maxPackageSize` | `5 GB` | Package caps. |
| `maxFilesPerPackage` | `1000` | ZIP file cap. |
| `memoryFallbackLimit` | `1 GB` | Last-resort in-memory receiver cap. |
| `chunkSize` | `64 KB` | Data-channel chunk size. |
| `highWaterMark` / `lowWaterMark` | `4 MB` / `1 MB` | Backpressure. |
| `ackBytes` / `ackIntervalMs` | `1 MB` / `500 ms` | Receiver ACK cadence. |
| `offerTimeoutMs` | `120 s` | How long a receiver has to accept an offer. |
| `completeTimeoutMs` | `120 s` | How long the sender waits for final confirmation. |
| `reconnectMaxAttempts` | `8` | Receiver reconnect attempts. |
| `reconnectGraceMs` | `12 s` | How long a dropped receiver waits for the sender before reporting the room closed. |
| `heartbeatIntervalMs` / `heartbeatTimeoutMs` | `4 s` / `12 s` | Receiver pings and dead-sender detection. |
| `senderHeartbeatTimeoutMs` | `15 s` | How long the sender waits for a receiver response before marking it disconnected. |
| `receiverDisconnectTtlMs` | `30 s` | How long a disconnected receiver stays in the sender list before removal. |
| `peer` | `{ debug: 0 }` | PeerJS options. Leave host/port/path unset for PeerJS cloud. |
| `turn.credentialsUrl` | `./turn-credentials.json` | TURN credential endpoint generated at deploy time. |
| `turn.iceServers` | `[]` | Static RTCIceServer array from any TURN provider. |
| `turn.stunServers` | Google + Cloudflare | STUN servers added to every connection. |
| `turn.fallbackIceServers` | PeerJS public TURN | Last-resort shared relay; often blocked. |

### TURN relay setup (required on many mobile networks)

Direct WebRTC works on friendly networks, but mobile carriers, hotel/campus Wi-Fi, symmetric NAT, and CGNAT often block peer-to-peer UDP. Those networks need a **TURN relay**. The shared PeerJS TURN server on port 3478 is frequently rate-limited or blocked and is only a best-effort fallback.

This repository uses **Turnix** (10 GB/month free, no credit card). The API token is read only by the GitHub Actions workflow from the `TURNIX_API_TOKEN` repository secret:

1. Create a free Turnix project and API token at <https://turnix.io>.
2. Add the token as the `TURNIX_API_TOKEN` repository secret.
3. Set GitHub Pages **Source** to **GitHub Actions**.
4. Push to `main` or run the **Deploy P2P Drop** workflow.

The workflow calls Turnix, writes a 24-hour `turn-credentials.json` into the
deployed artifact, and redeploys every 12 hours. The generated TURN credential
is public to app clients (as it must be) but expires, and the Turnix token is
never exposed. The free plan has a 10 GB hard cap and no card.

For local development, generate the same file without committing it:

```sh
TURNIX_API_TOKEN=<your-token> node scripts/fetch-turn-credentials.mjs turn-credentials.json
```

`turn-credentials.json` and `dist/` are ignored by git.

**Alternative — Cloudflare/Turnix Worker.** If you prefer a Worker-hosted
credential endpoint, see [`cloudflare/README.md`](cloudflare/README.md) and set
`turn.credentialsUrl` to the Worker URL. The Worker is free on Cloudflare's
no-card plan.

**Alternative — self-hosted coturn.** Set `turn.iceServers` to your coturn
URLs, including TLS/TCP on 443 for restrictive networks:

```js
turn: {
  credentialsUrl: '',
  iceServers: [
    {
      urls: [
        'turn:turn.example.com:3478',
        'turn:turn.example.com:3478?transport=tcp',
        'turns:turn.example.com:443?transport=tcp',
      ],
      username: '...',
      credential: '...',
    },
  ],
  // ...
},
```

The old public `openrelayproject` credentials are no longer reliable. Do not use
them for production. Metered's larger free tier now generally requires a card;
Turnix and Cloudflare are the no-card paths.

After adding a relay, test from two networks (for example, phone on mobile data and desktop on Wi-Fi). The receiver's error should no longer be “Could not establish a direct connection.”

### Self-hosted PeerServer

The public PeerJS cloud has no SLA. For production, run a PeerServer and set:

```js
peer: {
  host: 'peer.example.com',
  port: 443,
  path: '/',
  secure: true,
  debug: 0,
},
```

Add your own STUN/TURN configuration for reliable NAT traversal. TURN credentials are visible to clients; use short-lived credentials.

## Validation performed

These checks were run during v2 development in Chromium through the OpenCode browser tool.

| # | Area | Result |
| --- | --- | --- |
| 1 | JS syntax: `node --check` on all modules | Pass |
| 2 | Manual room join + sender approval | Pass |
| 3 | QR invite with 128-bit key: auto-approved, no manual step | Pass |
| 4 | Wrong QR key: rejected with “Invalid room key”, no pending receiver | Pass |
| 5 | Room lock: late receiver rejected with “room locked” | Pass |
| 6 | 10 receivers connected; 11th got “room full” | Pass |
| 7 | 5 packages to 5 receivers: 4 active, 5th queued | Pass |
| 8 | Different files sent to different receivers; both hashes matched | Pass |
| 9 | 2 MB single file, memory fallback: SHA-256 matched | Pass |
| 10 | Folder with nested paths → ZIP → download → extract: files and contents matched | Pass |
| 11 | 100 MB file to disk via File System Access path | Pass |
| 12 | Mid-transfer connection drop at ~3 MB ACKed; resumed and final SHA-256 matched | Pass |
| 13 | Oversized package: >5 GB rejected | Pass |
| 14 | Oversized ZIP: 1,001 files rejected | Pass |
| 15 | Drag/drop file created a package | Pass |
| 16 | 375 px responsive check: landing, sender, receiver, transfer panel; no horizontal overflow | Pass |
| 17 | Lighthouse landing: Accessibility 100, Best Practices 100, SEO 100 | Pass |
| 18 | Landing card (including the “NO UPLOAD” sticker): ±10° tilt follows pointer; returns flat on leave | Pass |
| 19 | Custom cursor: hollow neon-green outline, same arrow shape, no trail, expands over the card, hides over text inputs, restores native cursor in QR dialog | Pass |
| 20 | Lighthouse sender view: Accessibility 100, Best Practices 100, SEO 100 | Pass |
| 21 | Public TURN audit: PeerJS shared TURN and retired Open Relay endpoints produced no relay candidates | Confirmed failure |
| 22 | TURN credentials URL / static ICE configuration is loaded before PeerJS creation | Pass (mocked endpoint) |
| 23 | Turnix credential relay: TURN allocation produced multiple relay ICE candidates | Pass (7 relay candidates, eu-central) |
| 24 | GitHub Actions TURN deployment keeps `TURNIX_API_TOKEN` only in repository secrets | Pass (workflow only reads the secret) |
| 25 | Forced relay end-to-end: 128 KB file through Turnix, direct candidates disabled | Pass (SHA-256 matched) |
| 26 | Receiver capability labels: disk / browser storage / memory, with negotiated limits | Pass (disk and OPFS observed) |
| 27 | OPFS receiver path: 128 KB file saved in browser storage and downloaded | Pass (SHA-256 matched) |
| 28 | Receiver rename after approval updates the sender list live | Pass |
| 29 | Lock and unlock prompts appear on sender and receiver with themed tones | Pass |
| 30 | Sender leaves: connected receiver gets `room-closed` immediately | Pass (50 ms) |
| 31 | Sender tab closes abruptly: heartbeat + grace reports the room unavailable | Pass (~23 s, no infinite reconnect) |
| 32 | Nonexistent room code reports closed/missing instead of reconnecting | Pass |
| 33 | 375 px receiver room, name editor, lock alert, and offer panel: no horizontal overflow | Pass |
| 34 | Lighthouse receiver view: Accessibility 100, Best Practices 100, SEO 100 | Pass |
| 35 | Scrollbar visually hidden while wheel, touch, and keyboard scrolling still work | Pass |
| 36 | Compact prompt design: sans-serif text, centered dismiss button, tone dot, 375 px wrap without overflow | Pass |
| 37 | Receiver clicks Leave: removed from sender list immediately | Pass (24 ms) |
| 38 | Receiver tab closes abruptly: marked reconnecting, then removed after TTL | Pass (detected ~18 s, removed ~43 s) |

Notes:

- The 100 MB disk test used an OPFS-backed file handle in place of the native picker so the browser test could inspect the written bytes. The app code path (`DiskWriter` + `FileSystemWritableFileStream`) was exercised.
- A real 5 GB transfer, native picker interaction, Firefox/Safari, physical mobile devices, and TURN-only networks were not tested.
- Resume was tested for a reconnecting data channel with both pages open, not a page reload.
- The ZIP builder stores files without compression, so a media-heavy folder will be approximately its original size.

## Project layout

```
index.html              # landing, sender room, receiver room, QR dialog
style.css               # responsive editorial UI
.github/workflows/
  pages.yml             # build, fetch Turnix credentials, deploy Pages
scripts/
  fetch-turn-credentials.mjs  # generates short-lived TURN JSON at deploy time
cloudflare/
  turn-worker.js        # optional Worker-hosted TURN credential broker
  README.md
js/
  config.js             # limits, timeouts, PeerJS options
  utils.js              # codes, keys, HMAC, paths, formatting
  effects.js            # landing 3D tilt and custom cursor
  turn.js               # ICE/TURN configuration loading
  zip.js                # drag/drop traversal, OPFS ZIP building
  session.js            # SenderRoom, ReceiverLink, approval, reconnect
  transfer.js           # resume-aware sender, disk/memory writers
  main.js               # UI state, packages, jobs, receivers
vendor/
  peerjs.min.js         # PeerJS 1.5.5
  client-zip.js         # streaming ZIP generator
  qrcode.js             # QR generator
  *.LICENSE / *.txt     # upstream licenses
```

## Known limitations

- No page-reload resume.
- No checksum verification.
- No folder save on non-Chromium receivers; they receive a ZIP (or a single file) instead.
- Browsers without File System Access or OPFS fall back to a 1 GB in-memory receiver. OPFS-based 5 GB transfers also depend on the browser's storage quota and may require freeing space.
- The sender's browser storage quota and the receiver's disk/OPFS quota must both be large enough for 5 GB packages.
- Public PeerJS signaling has no SLA.
- A 6-digit manual code is still guessable; approval and room lock are the mitigations.
- Background tabs are throttled by browsers. Keep both tabs visible.
- OPFS ZIP creation needs free browser storage and can take time for large folders.
- The custom cursor and 3D tilt run only on fine-pointer devices without reduced-motion preference; form fields keep the native text cursor.
- Mobile/CGNAT networks need a TURN relay. Configure `turn.credentialsUrl` or `turn.iceServers`; the shared PeerJS fallback is not dependable.

## Credits

- PeerJS 1.5.5 — MIT.
- client-zip 2.4.5 — MIT.
- qrcode-generator 1.4.4 — MIT.
- App code — MIT, see `LICENSE`.
