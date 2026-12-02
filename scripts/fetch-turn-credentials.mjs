import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const token = process.env.TURNIX_API_TOKEN;
const output = process.argv[2] || 'turn-credentials.json';

if (!token) {
  console.error('TURNIX_API_TOKEN is not set. Add it as a GitHub Actions secret.');
  process.exit(1);
}

const response = await fetch('https://turnix.io/api/v1/credentials/ice', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ ttl: 86400 }),
});

if (!response.ok) {
  console.error(`Turnix credential request failed with HTTP ${response.status}.`);
  process.exit(1);
}

const data = await response.json();
if (!data || !Array.isArray(data.iceServers) || data.iceServers.length === 0) {
  console.error('Turnix returned no iceServers.');
  process.exit(1);
}

const payload = {
  generatedAt: new Date().toISOString(),
  expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : null,
  iceServers: data.iceServers,
};

await mkdir(path.dirname(path.resolve(output)), { recursive: true });
await writeFile(output, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
console.log(`Wrote ${data.iceServers.length} ICE server entries to ${output}.`);
