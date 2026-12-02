import { APP_CONFIG } from './config.js';

const DIGITS = '0123456789';

/** Cryptographically random numeric room code. */
export function generateCode(length = APP_CONFIG.codeLength) {
  const bytes = new Uint8Array(length * 2);
  crypto.getRandomValues(bytes);
  let code = '';
  let index = 0;
  while (code.length < length) {
    if (index >= bytes.length) {
      crypto.getRandomValues(bytes);
      index = 0;
    }
    const value = bytes[index++];
    // Rejection sampling avoids modulo bias (250 is the largest multiple of 10 below 256).
    if (value < 250) code += DIGITS[value % 10];
  }
  return code;
}

export function isValidCode(code) {
  return typeof code === 'string' && new RegExp(`^\\d{${APP_CONFIG.codeLength}}$`).test(code);
}

export function randomBytes(length) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

export function bytesToBase64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(value) {
  if (typeof value !== 'string') throw new Error('Invalid key.');
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function generateSecret() {
  return bytesToBase64Url(randomBytes(APP_CONFIG.keyBytes));
}

export function randomHex(length = 16) {
  return Array.from(randomBytes(length), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function randomToken() {
  return bytesToBase64Url(randomBytes(18));
}

export function createId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return randomHex(16);
}

export async function hmacProof(secretBase64Url, nonce) {
  const key = await crypto.subtle.importKey(
    'raw',
    base64UrlToBytes(secretBase64Url),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(nonce));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function proofsMatch(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function sanitizeFileName(name) {
  if (typeof name !== 'string') return 'download';
  const cleaned = name
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/g, '');
  return (cleaned || 'download').slice(0, APP_CONFIG.maxNameLength);
}

function sanitizeSegment(segment) {
  let value = String(segment)
    .replace(/[\u0000-\u001f\u007f<>:"|?*\\]/g, '_')
    .replace(/^\.+$/, '_')
    .trim()
    .replace(/[. ]+$/g, '');
  if (!value) value = '_';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(value)) value = `_${value}`;
  return value.slice(0, 120);
}

/** Normalize a relative path for safe use inside a ZIP and download. */
export function sanitizeRelativePath(input) {
  return String(input || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter((part) => part && part !== '.' && part !== '..')
    .map(sanitizeSegment)
    .join('/');
}

export function normalizeReceiverName(name) {
  const value = String(name || '').replace(/\s+/g, ' ').trim();
  return value.slice(0, APP_CONFIG.maxReceiverNameLength) || 'Receiver';
}

export function formatBytes(bytes, decimals = 1) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exponent;
  const places = exponent === 0 ? 0 : value >= 100 ? 0 : decimals;
  return `${value.toFixed(places)} ${units[exponent]}`;
}

export function formatSpeed(bytesPerSecond) {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '—';
  return `${formatBytes(bytesPerSecond)}/s`;
}

export function formatEta(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  const total = Math.ceil(seconds);
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const secs = total % 60;
  if (minutes < 60) return `${minutes}m ${secs.toString().padStart(2, '0')}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${(minutes % 60).toString().padStart(2, '0')}m`;
}

export function formatPercent(value) {
  if (!Number.isFinite(value)) return '0%';
  return `${Math.max(0, Math.min(100, value)).toFixed(value >= 10 ? 0 : 1)}%`;
}

export function formatCount(value, singular, plural = `${singular}s`) {
  return `${value} ${value === 1 ? singular : plural}`;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function getInitials(name) {
  const parts = String(name || '').trim().split(/\s+/).slice(0, 2);
  const initials = parts.map((part) => part[0] || '').join('').toUpperCase();
  return initials || 'R';
}

export function getFileKind(name) {
  const extension = String(name).split('.').pop()?.toLowerCase() || '';
  if (extension === 'zip') return 'zip';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg'].includes(extension)) return 'image';
  if (['mp4', 'webm', 'mov', 'mkv', 'avi'].includes(extension)) return 'video';
  if (['mp3', 'wav', 'ogg', 'm4a', 'flac'].includes(extension)) return 'audio';
  if (extension === 'pdf') return 'pdf';
  if (['txt', 'md', 'json', 'csv', 'js', 'ts', 'html', 'css'].includes(extension)) return 'text';
  return 'file';
}

export function parseJoinHash() {
  const raw = location.hash.replace(/^#/, '');
  if (!raw) return { code: null, key: null };
  let params;
  if (raw.startsWith('/')) {
    const query = raw.split('?')[1] || '';
    params = new URLSearchParams(query);
  } else {
    params = new URLSearchParams(raw);
  }
  const code = params.get('code') || params.get('room');
  const key = params.get('key');
  return {
    code: isValidCode(code) ? code : null,
    key: typeof key === 'string' && key.length >= 16 ? key : null,
  };
}

export function buildJoinUrl(code, key) {
  const base = `${location.origin}${location.pathname}`;
  const params = new URLSearchParams();
  if (code) params.set('code', code);
  if (key) params.set('key', key);
  return `${base}#${params.toString()}`;
}

export function isAbortError(error) {
  return error?.name === 'AbortError' || error?.code === 'canceled';
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class SpeedMeter {
  constructor(windowMs = 2000) {
    this.windowMs = windowMs;
    this.samples = [];
  }

  reset() {
    this.samples = [];
  }

  add(totalBytes, now = performance.now()) {
    if (!Number.isFinite(totalBytes) || totalBytes < 0) return;
    this.samples.push({ total: totalBytes, t: now });
    const cutoff = now - this.windowMs;
    while (this.samples.length > 2 && this.samples[0].t < cutoff) this.samples.shift();
  }

  getSpeed(now = performance.now()) {
    if (this.samples.length < 2) return 0;
    const last = this.samples[this.samples.length - 1];
    if (now - last.t > 1500) return 0;
    const first = this.samples[0];
    const seconds = (last.t - first.t) / 1000;
    if (seconds <= 0) return 0;
    return Math.max(0, (last.total - first.total) / seconds);
  }
}
