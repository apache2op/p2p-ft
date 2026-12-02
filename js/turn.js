import { APP_CONFIG } from './config.js';

let cached = null;

function normalizeUrls(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const urls = value.filter((url) => typeof url === 'string' && url.trim());
    return urls.length ? urls : null;
  }
  return null;
}

function normalizeIceServers(list) {
  if (!Array.isArray(list)) return [];
  const output = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const urls = normalizeUrls(entry.urls ?? entry.url);
    if (!urls) continue;
    const server = { urls };
    if (typeof entry.username === 'string') server.username = entry.username;
    if (typeof entry.credential === 'string') server.credential = entry.credential;
    output.push(server);
  }
  return output;
}

function extractIceServers(data) {
  if (Array.isArray(data)) return normalizeIceServers(data);
  if (data && Array.isArray(data.iceServers)) return normalizeIceServers(data.iceServers);
  return [];
}

async function fetchRelayCredentials() {
  const url = APP_CONFIG.turn.credentialsUrl;
  if (!url) return { servers: [], error: null };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const response = await fetch(url, {
      cache: 'no-store',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      return { servers: [], error: `TURN credentials request failed (${response.status}).` };
    }
    const data = await response.json();
    const servers = extractIceServers(data);
    if (!servers.length) {
      return { servers: [], error: 'TURN credentials response did not contain any iceServers.' };
    }
    return { servers, error: null };
  } catch (error) {
    return {
      servers: [],
      error: error?.name === 'AbortError'
        ? 'TURN credentials request timed out.'
        : 'TURN credentials could not be loaded.',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolve the ICE server list once per page load. A configured Metered (or
 * compatible) credential URL is preferred; a static iceServers array is also
 * supported. The shared PeerJS TURN relay is only a last-resort fallback.
 */
export async function loadIceServers() {
  if (cached) return cached;

  const stun = (APP_CONFIG.turn.stunServers || []).map((urls) => ({ urls }));
  let relay = [];
  let source = 'fallback';
  let error = null;

  const staticServers = normalizeIceServers(APP_CONFIG.turn.iceServers);
  if (staticServers.length) {
    relay = staticServers;
    source = 'static';
  } else if (APP_CONFIG.turn.credentialsUrl) {
    const result = await fetchRelayCredentials();
    if (result.servers.length) {
      relay = result.servers;
      source = 'credentials';
    } else {
      error = result.error;
    }
  }

  if (!relay.length) {
    relay = normalizeIceServers(APP_CONFIG.turn.fallbackIceServers);
    source = 'fallback';
  }

  cached = {
    iceServers: [...stun, ...relay],
    configured: source !== 'fallback',
    source,
    error,
  };
  return cached;
}

export function buildPeerOptions(iceServers) {
  const baseConfig = APP_CONFIG.peer.config && typeof APP_CONFIG.peer.config === 'object'
    ? APP_CONFIG.peer.config
    : {};
  return {
    ...APP_CONFIG.peer,
    config: {
      ...baseConfig,
      iceServers,
      sdpSemantics: 'unified-plan',
    },
  };
}
