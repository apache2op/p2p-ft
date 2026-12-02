# Free TURN setup (no credit card)

P2P Drop needs a TURN relay on mobile/CGNAT, corporate, campus, and some home
networks. There is no reliable public no-auth TURN service; the old PeerJS and
Open Relay relays are blocked or retired.

Two free options do **not** require a credit card:

- **Cloudflare Realtime TURN** — 1 TB/month free, then $0.05/GB
- **Turnix** — 10 GB/month free, no overage

Both require a tiny credential broker because the TURN secret must not be
shipped to the browser. The app already accepts a `turn.credentialsUrl` that
returns `{ "iceServers": [...] }`.

## Option 1: Cloudflare Realtime TURN + Worker

### 1. Create a free Cloudflare account

Sign up at <https://dash.cloudflare.com/sign-up>. Cloudflare's free plan does
not require a card. The product page advertises “Start building for free — no
credit card required.”

If Cloudflare asks for a payment method for Realtime in your region, use
Turnix below instead.

### 2. Create a TURN key

In the Cloudflare dashboard:

1. Open **Realtime**.
2. Open **TURN Server**.
3. Create a TURN server/key.
4. Copy the **Turn Token ID** and the **API Token**.
5. Keep the API token secret.

### 3. Create the Worker

1. Open **Workers & Pages → Create → Worker**.
2. Name it something like `p2p-drop-turn`.
3. Deploy the starter Worker, then choose **Edit code**.
4. Replace the code with [`turn-worker.js`](./turn-worker.js).
5. Add these variables under **Settings → Variables and Secrets**:
   - `TURN_PROVIDER` = `cloudflare`
   - `CLOUDFLARE_TURN_KEY_ID` = your Turn Token ID
   - `CLOUDFLARE_TURN_TOKEN` = your API Token (mark it secret)
   - `ALLOWED_ORIGINS` = `https://apache2op.github.io,http://localhost:8080,http://127.0.0.1:8080`
6. Deploy again and copy the Worker URL, for example:

```text
https://p2p-drop-turn.<your-subdomain>.workers.dev
```

The Worker returns short-lived ICE servers and never exposes the TURN secret
to the browser.

### 4. Point the app at the Worker

Edit `js/config.js`:

```js
turn: {
  credentialsUrl: 'https://p2p-drop-turn.<your-subdomain>.workers.dev',
  iceServers: [],
  // ...
},
```

Commit and push. The app will fetch the Worker URL at startup and pass the
returned STUN/TURN entries to PeerJS.

## Option 2: Turnix + Worker

Turnix's free plan includes 10 GB/month and explicitly says “No credit card
required.”

1. Sign up at <https://turnix.io/signup>.
2. Create a project.
3. Create a **project API token** and keep it secret.
4. Deploy the same Worker with:
   - `TURN_PROVIDER` = `turnix`
   - `TURNIX_API_TOKEN` = your project API token
5. Set `turn.credentialsUrl` to the Worker URL.

Turnix requires credentials to be requested from a backend; the Worker is that
backend. Do not put the Turnix token in `js/config.js`.

## Verify the relay

Open the Worker URL in a browser or run:

```sh
curl -s https://p2p-drop-turn.<your-subdomain>.workers.dev
```

Expected shape:

```json
{
  "iceServers": [
    { "urls": ["stun:stun.cloudflare.com:3478"] },
    {
      "urls": [
        "turn:turn.cloudflare.com:3478?transport=udp",
        "turn:turn.cloudflare.com:3478?transport=tcp",
        "turns:turn.cloudflare.com:5349?transport=tcp"
      ],
      "username": "...",
      "credential": "..."
    }
  ]
}
```

Then open the app on two different networks and connect. The receiver's error
should no longer be “Could not establish a direct connection.” A TURN relay
candidate will be present even when direct ICE fails.

## Important notes

- The Worker URL is public; the TURN secret is not.
- Restrict `ALLOWED_ORIGINS` to your production domain. The default includes
  the GitHub Pages origin and local test origins.
- Cloudflare's free tier is 1 TB/month; Turnix's is 10 GB/month. Both are
  shared by relayed traffic only.
- TURN relays encrypted WebRTC traffic; it cannot read file contents.
- If you open the QR link on iPhone from a scanner's in-app browser, also open
  it in Safari or Chrome. In-app WebViews can block WebRTC independently.
