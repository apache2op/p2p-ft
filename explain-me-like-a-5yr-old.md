Imagine two children want to pass a giant box of Lego bricks. They cannot walk into each other’s houses, so they need a secret tunnel.

## The journey, step by step

1. **The sender opens the app and makes a room.**  
   The app creates a short room code and a secret key. The sender’s browser registers with **PeerJS (Peer JavaScript) Cloud**, which acts like a teacher who knows where each child is. The teacher only helps them find each other; it never sees the Lego.

2. **The receiver enters the code or scans the QR (Quick Response) code.**  
   The receiver’s browser asks the teacher, “Where is the sender?” The teacher introduces the two browsers.

3. **The browsers exchange introductions.**  
   They use **SDP (Session Description Protocol)** to describe what kind of connection they can make, and **ICE (Interactive Connectivity Establishment)** to try possible routes. They also use **STUN (Session Traversal Utilities for Network Address Translation)** to discover their public addresses.

4. **They try to build a direct tunnel.**  
   If the two homes are reachable, the browsers make a direct **P2P (Peer-to-Peer)** connection. This is the fastest path.  
   If a router or mobile network blocks the direct path — including **NAT (Network Address Translation)** or **CGNAT (Carrier-Grade Network Address Translation)** — they use **TURN (Traversal Using Relays around Network Address Translation)**. TURN is like a mailroom: it passes sealed boxes between them, but it cannot open the boxes.

5. **They do a secret handshake.**  
   The sender sends a random challenge. The receiver proves it knows the room key using **HMAC (Hash-based Message Authentication Code)**. For a manual code, the sender must also click **Approve**. This stops strangers from entering.

6. **The sender offers the file.**  
   The sender says, “I have a file called `holiday.zip`, and it is this big.” A **ZIP** is a compressed archive — like a folder packed into one file.  
   The receiver chooses where to keep it:
   - **Disk** — straight into a chosen folder.
   - **OPFS (Origin Private File System)** — inside the browser’s private storage, then downloaded.
   - **Memory** — held in the browser’s RAM, with a smaller size limit.

7. **The file is cut into small pieces.**  
   The sender slices the file into pieces of about **64 kilobytes** each. The pieces travel through an encrypted **WebRTC (Web Real-Time Communication)** data channel.  
   WebRTC uses **DTLS (Datagram Transport Layer Security)** so the pieces are locked inside a private tunnel. Even the TURN mailroom cannot read them.

8. **The receiver writes each piece and says “got it.”**  
   The receiver writes the piece to disk, OPFS, or memory, then sends an **ACK (acknowledgement)** saying, “I received this much, and I safely saved this much.”  
   If the sender is sending too fast, the browser says, “Slow down!” This is called **backpressure**. It prevents the receiver from being flooded.

9. **The sender finishes.**  
   After the last piece, the sender says, “That’s all.” The receiver flushes the remaining data, closes the file, checks the total size, and replies, “Complete!” Now the file is ready.

10. **If the tunnel breaks, they resume.**  
    The receiver remembers the last piece it safely saved. When the connection returns, it tells the sender, “Start from this piece.” The sender continues from there instead of starting over.

## The important privacy part

- **GitHub Pages** only serves the app itself — the HTML, CSS, and JavaScript. It never receives your files.
- **PeerJS Cloud** only helps the browsers find each other.
- **TURN** only relays sealed, encrypted pieces when a direct tunnel is impossible.
- Your file is never stored on an application server.

```text
Sender device
   │
   │  encrypted WebRTC tunnel
   ▼
Receiver device

Signaling helper: “They are over there.”
TURN mailroom: “I can pass the sealed boxes if the direct tunnel is blocked.”
```

In one sentence: **the sender chops the file into encrypted pieces, the browsers build the best tunnel they can, and the receiver puts the pieces back together while confirming every safe step.**
