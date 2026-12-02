/**
 * P2P Drop TURN credential broker.
 *
 * Deploy this as a free Cloudflare Worker. It keeps the TURN provider secret
 * on the server and returns short-lived ICE servers to the static app.
 *
 * Supported providers:
 *   - cloudflare (default): Cloudflare Realtime TURN, 1 TB/month free
 *   - turnix: Turnix, 10 GB/month free, no credit card required
 *
 * Environment variables:
 *   TURN_PROVIDER                 "cloudflare" or "turnix"
 *   CLOUDFLARE_TURN_KEY_ID        Cloudflare TURN key ID
 *   CLOUDFLARE_TURN_TOKEN         Cloudflare TURN key API token
 *   TURNIX_API_TOKEN              Turnix project API token
 *   ALLOWED_ORIGINS               Comma-separated origins (default below)
 */

function corsHeaders(request, env) {
  const allowed = String(
    env.ALLOWED_ORIGINS ||
    'https://apache2op.github.io,http://localhost:8080,http://127.0.0.1:8080',
  )
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  const origin = request.headers.get('Origin') || '';
  const allowedOrigin = allowed.includes(origin) ? origin : allowed[0] || '';
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

async function cloudflareCredentials(env) {
  const keyId = env.CLOUDFLARE_TURN_KEY_ID;
  const token = env.CLOUDFLARE_TURN_TOKEN;
  if (!keyId || !token) throw new Error('Cloudflare TURN key is not configured.');

  const response = await fetch(
    `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ttl: 86400 }),
    },
  );
  if (!response.ok) {
    throw new Error(`Cloudflare TURN returned ${response.status}.`);
  }
  return response.json();
}

async function turnixCredentials(env, clientIp) {
  const token = env.TURNIX_API_TOKEN;
  if (!token) throw new Error('Turnix API token is not configured.');

  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  // Turnix uses the end-user IP for nearest-region routing. Without this
  // header the Worker's own IP would be used.
  if (clientIp) headers['X-TURN-CLIENT-IP'] = clientIp;

  const response = await fetch('https://turnix.io/api/v1/credentials/ice', {
    method: 'POST',
    headers,
    // Turnix defaults to a 30-second TTL. A file transfer can last much
    // longer, so request a full day.
    body: JSON.stringify({ ttl: 86400 }),
  });
  if (!response.ok) {
    throw new Error(`Turnix returned ${response.status}.`);
  }
  return response.json();
}

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== 'GET' && request.method !== 'POST') {
      return new Response(JSON.stringify({ error: 'Method not allowed.' }), {
        status: 405,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    const provider = String(env.TURN_PROVIDER || 'cloudflare').toLowerCase();
    const clientIp =
      request.headers.get('CF-Connecting-IP') ||
      (request.headers.get('X-Forwarded-For') || '').split(',')[0].trim() ||
      null;
    try {
      const data = provider === 'turnix'
        ? await turnixCredentials(env, clientIp)
        : await cloudflareCredentials(env);
      const iceServers = data.iceServers || data?.v?.iceServers;
      if (!Array.isArray(iceServers) || iceServers.length === 0) {
        throw new Error('The TURN provider returned no iceServers.');
      }
      return new Response(JSON.stringify({ iceServers }), {
        headers: {
          ...cors,
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        },
      });
    } catch (error) {
      return new Response(JSON.stringify({ error: error.message || 'TURN credential error.' }), {
        status: 502,
        headers: {
          ...cors,
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        },
      });
    }
  },
};
