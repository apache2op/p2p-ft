import { APP_CONFIG, PROTOCOL_VERSION } from './config.js';
import { isAbortError } from './utils.js';

export class TransferError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'TransferError';
    this.code = code;
  }
}

export function parseControl(data) {
  if (typeof data !== 'string' || data.length > APP_CONFIG.maxControlLength) return null;
  let message;
  try {
    message = JSON.parse(data);
  } catch {
    return null;
  }
  if (!message || typeof message !== 'object' || typeof message.type !== 'string') return null;
  if (message.v !== undefined && message.v !== PROTOCOL_VERSION) return null;
  return message;
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
}

function sendJson(dc, message) {
  if (!dc || dc.readyState !== 'open') {
    throw new TransferError('closed', 'The connection is not open.');
  }
  try {
    dc.send(JSON.stringify(message));
  } catch (error) {
    throw new TransferError('send-failed', error?.message || 'Could not send data over the connection.');
  }
}

export function waitForBuffer(dc, signal) {
  if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  if (!dc || dc.readyState !== 'open') {
    return Promise.reject(new TransferError('closed', 'The connection is not open.'));
  }
  if (dc.bufferedAmount <= APP_CONFIG.highWaterMark) return Promise.resolve();

  return new Promise((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      dc.removeEventListener('bufferedamountlow', onLow);
      dc.removeEventListener('close', onClose);
      dc.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
    };

    const finish = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    };

    const onLow = () => {
      if (dc.readyState !== 'open') {
        finish(new TransferError('closed', 'The connection closed while sending.'));
        return;
      }
      finish(null);
    };
    const onClose = () => finish(new TransferError('closed', 'The connection closed while sending.'));
    const onError = () => finish(new TransferError('channel-error', 'The data channel reported an error while sending.'));
    const onAbort = () => finish(new DOMException('Aborted', 'AbortError'));

    const timer = setTimeout(
      () => finish(new TransferError('stalled', 'The connection stalled while sending.')),
      APP_CONFIG.bufferWaitTimeoutMs,
    );

    dc.addEventListener('bufferedamountlow', onLow);
    dc.addEventListener('close', onClose);
    dc.addEventListener('error', onError);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Send a package file (raw file or OPFS ZIP) from an absolute offset.
 * The receiver has already accepted the offer and opened its writer.
 */
export async function sendFileFromOffset({
  dc,
  file,
  jobId,
  name,
  mime,
  offset = 0,
  signal,
  onSent,
}) {
  if (!dc || dc.readyState !== 'open') {
    throw new TransferError('closed', 'The connection is not open.');
  }
  if (!file || typeof file.size !== 'number') {
    throw new TransferError('invalid-file', 'No readable package was selected.');
  }
  if (file.size > APP_CONFIG.maxFileSize) {
    throw new TransferError(
      'file-too-large',
      `Packages are limited to ${APP_CONFIG.maxFileSize / (1024 * 1024 * 1024)} GB.`,
    );
  }
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > file.size) {
    throw new TransferError('bad-offset', 'The resume offset is invalid.');
  }

  sendJson(dc, {
    v: PROTOCOL_VERSION,
    type: 'meta',
    jobId,
    name,
    size: file.size,
    mime: mime || 'application/octet-stream',
    offset,
  });

  let sent = offset;
  for (let position = offset; position < file.size; position += APP_CONFIG.chunkSize) {
    throwIfAborted(signal);
    await waitForBuffer(dc, signal);
    throwIfAborted(signal);

    const end = Math.min(position + APP_CONFIG.chunkSize, file.size);
    let buffer;
    try {
      buffer = await file.slice(position, end).arrayBuffer();
    } catch {
      throw new TransferError('read-failed', 'Could not read the package file.');
    }

    throwIfAborted(signal);
    if (!buffer || buffer.byteLength === 0) {
      throw new TransferError('read-failed', 'The package file could not be read.');
    }

    try {
      dc.send(buffer);
    } catch (error) {
      throw new TransferError('send-failed', error?.message || 'Could not send package data.');
    }

    sent += buffer.byteLength;
    onSent?.(sent);
  }

  throwIfAborted(signal);
  sendJson(dc, {
    v: PROTOCOL_VERSION,
    type: 'done',
    jobId,
    size: file.size,
  });

  return sent;
}

const FLUSH_BYTES = 1024 * 1024;
const FLUSH_MS = 500;

function concatenate(chunks, total) {
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    const view = chunk instanceof ArrayBuffer
      ? new Uint8Array(chunk)
      : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    output.set(view, offset);
    offset += view.byteLength;
  }
  return output;
}

/**
 * A receiver-side writer backed by the File System Access API.
 * Partial data is committed on close() so a reconnect can reopen at the
 * last durable offset.
 */
export class DiskWriter {
  constructor(fileHandle, name, mime) {
    this.fileHandle = fileHandle;
    this.name = name;
    this.mime = mime;
    this.writable = null;
    this.written = 0;
  }

  isOpen() {
    return Boolean(this.writable);
  }

  async open(offset = 0) {
    if (this.writable) await this.close();
    this.writable = await this.fileHandle.createWritable({ keepExistingData: offset > 0 });
    if (offset > 0) {
      await this.writable.truncate(offset);
      await this.writable.seek(offset);
    } else {
      await this.writable.truncate(0);
      await this.writable.seek(0);
    }
    this.written = offset;
  }

  async write(buffer) {
    if (!this.writable) throw new TransferError('writer-closed', 'The save file is not open.');
    await this.writable.write(buffer);
    this.written += buffer.byteLength;
  }

  async close() {
    if (!this.writable) return;
    const writable = this.writable;
    this.writable = null;
    await writable.close();
  }

  async abort() {
    if (!this.writable) return;
    const writable = this.writable;
    this.writable = null;
    await writable.abort().catch(() => {});
  }

  getResult() {
    return {
      mode: 'disk',
      name: this.name,
      mime: this.mime,
      size: this.written,
      fileHandle: this.fileHandle,
    };
  }
}

/**
 * A receiver-side writer backed by origin-private file system storage.
 * It behaves like DiskWriter, but the file is kept in the browser and turned
 * into a download link when complete. This lets phones accept large packages
 * without holding them in RAM.
 */
export class OpfsWriter extends DiskWriter {
  constructor(fileHandle, name, mime, opfsName) {
    super(fileHandle, name, mime);
    this.opfsName = opfsName;
  }

  getResult() {
    return {
      ...super.getResult(),
      mode: 'opfs',
      opfsName: this.opfsName,
    };
  }

  async abort() {
    await super.abort();
    try {
      const root = await navigator.storage.getDirectory();
      await root.removeEntry(this.opfsName).catch(() => {});
    } catch {
      // Best effort; the periodic cleanup handles leftovers.
    }
  }
}

/**
 * Memory fallback writer for browsers without the File System Access API.
 * The whole file is held in memory, so this path is capped at 1 GB.
 */
export class MemoryWriter {
  constructor(name, mime) {
    this.name = name;
    this.mime = mime || 'application/octet-stream';
    this.chunks = [];
    this.written = 0;
    this.blob = null;
  }

  isOpen() {
    return true;
  }

  async open(offset = 0) {
    if (offset > this.written) {
      throw new TransferError('bad-offset', 'The in-memory save offset is invalid.');
    }
    this.trimTo(offset);
    this.written = offset;
    this.blob = null;
  }

  trimTo(offset) {
    if (offset >= this.written) return;
    let remaining = offset;
    const kept = [];
    for (const chunk of this.chunks) {
      if (remaining <= 0) break;
      if (chunk.byteLength <= remaining) {
        kept.push(chunk);
        remaining -= chunk.byteLength;
      } else {
        kept.push(chunk.slice(0, remaining));
        remaining = 0;
      }
    }
    this.chunks = kept;
    this.written = offset;
  }

  async write(buffer) {
    this.chunks.push(buffer);
    this.written += buffer.byteLength;
    if (this.written > APP_CONFIG.memoryFallbackLimit) {
      throw new TransferError(
        'memory-limit',
        `The in-memory fallback is limited to ${APP_CONFIG.memoryFallbackLimit / (1024 * 1024 * 1024)} GB.`,
      );
    }
  }

  async close() {
    this.blob = new Blob(this.chunks, { type: this.mime });
  }

  async abort() {
    this.chunks = [];
    this.written = 0;
    this.blob = null;
  }

  getResult() {
    return {
      mode: 'memory',
      name: this.name,
      mime: this.mime,
      size: this.written,
      blob: this.blob,
    };
  }
}

/**
 * Receives one package on one connection. The session feeds it strings and
 * ArrayBuffers in order; it writes durably, ACKs progress, and exposes resume
 * information on interruption.
 */
export class TransferReceiver {
  constructor({
    jobId,
    name,
    size,
    mime,
    writer,
    sendControl,
    onProgress,
    onDone,
    onError,
    onCancel,
    onInterrupted,
  }) {
    this.jobId = jobId;
    this.name = name;
    this.size = size;
    this.mime = mime || 'application/octet-stream';
    this.writer = writer;
    this.sendControl = sendControl;
    this.onProgress = onProgress;
    this.onDone = onDone;
    this.onError = onError;
    this.onCancel = onCancel;
    this.onInterrupted = onInterrupted;

    this.state = 'idle';
    this.received = 0;
    this.buffer = [];
    this.bufferedBytes = 0;
    this.lastAckWritten = 0;
    this.flushTimer = null;
    this.flushing = false;
    this.flushAgain = false;
    this.flushPromise = Promise.resolve();
    this._chain = Promise.resolve();
    this._interrupted = false;
  }

  handleData(data) {
    let safeData = data;
    if (data instanceof ArrayBuffer) {
      safeData = data.slice(0);
    } else if (ArrayBuffer.isView(data)) {
      safeData = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    }
    this._chain = this._chain
      .then(() => this._process(safeData))
      .catch((error) => {
        if (isAbortError(error)) return;
        return this._fail(error?.message || 'The transfer failed.', { send: true, abortWriter: true });
      });
    return this._chain;
  }

  async _process(data) {
    if (typeof data === 'string') {
      const message = parseControl(data);
      if (!message) {
        this._fail('The sender sent an invalid control message.');
        return;
      }
      if (message.jobId && message.jobId !== this.jobId) return;
      if (message.type === 'meta') {
        await this._handleMeta(message);
        return;
      }
      if (message.type === 'done') {
        await this._handleDone(message);
        return;
      }
      if (message.type === 'cancel') {
        await this._handleCancel(String(message.reason || 'The sender canceled the transfer.').slice(0, 300));
        return;
      }
      if (message.type === 'error') {
        await this._fail(String(message.message || 'The sender reported an error.').slice(0, 300), {
          send: false,
          abortWriter: true,
        });
      }
      return;
    }

    let buffer = null;
    if (data instanceof ArrayBuffer) buffer = data;
    else if (ArrayBuffer.isView(data)) buffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    if (!buffer) {
      this._fail('The sender sent an unsupported data format.');
      return;
    }
    await this._handleChunk(buffer);
  }

  async _handleMeta(message) {
    if (message.jobId !== this.jobId) return;
    if (!Number.isSafeInteger(message.size) || message.size < 0 || message.size > APP_CONFIG.maxFileSize) {
      this._fail('The sender sent an invalid file size.');
      return;
    }
    if (message.size !== this.size) {
      this._fail('The sender changed the package size.');
      return;
    }
    const offset = Number(message.offset);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > this.size) {
      this._fail('The sender sent an invalid resume offset.');
      return;
    }
    if (this.writer.written !== offset || !this.writer.isOpen()) {
      try {
        await this.writer.open(offset);
      } catch (error) {
        this._fail(error?.message || 'Could not open the save destination.', { send: true, abortWriter: false });
        return;
      }
    }
    this.state = 'receiving';
    this.received = offset;
    this.lastAckWritten = offset;
    this._interrupted = false;
    this._sendAck();
    this.onProgress?.({ received: this.received, written: this.writer.written, size: this.size });
  }

  async _handleChunk(buffer) {
    if (this.state !== 'receiving') {
      this._fail('Received package data before the transfer started.');
      return;
    }
    const length = buffer.byteLength;
    if (length <= 0) return;
    if (length > APP_CONFIG.chunkSize * 2) {
      this._fail('The sender sent an oversized data chunk.');
      return;
    }
    if (this.received + length > this.size) {
      this._fail('The sender sent more data than the declared package size.');
      return;
    }

    this.buffer.push(buffer);
    this.bufferedBytes += length;
    this.received += length;
    this.onProgress?.({ received: this.received, written: this.writer.written, size: this.size });

    if (this.bufferedBytes >= FLUSH_BYTES) {
      await this.flushBuffer();
    } else if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        void this.flushBuffer();
      }, FLUSH_MS);
    }
  }

  async flushBuffer(force = false) {
    if (this.flushing) {
      this.flushAgain = true;
      return this.flushPromise;
    }
    if (!this.buffer.length) return;
    if (!force && this.bufferedBytes < FLUSH_BYTES) return;

    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }

    const chunks = this.buffer;
    const total = this.bufferedBytes;
    this.buffer = [];
    this.bufferedBytes = 0;
    this.flushing = true;

    this.flushPromise = (async () => {
      try {
        const buffer = concatenate(chunks, total);
        await this.writer.write(buffer);
        this.lastAckWritten = this.writer.written;
        this._sendAck();
        this.onProgress?.({ received: this.received, written: this.writer.written, size: this.size });
      } finally {
        this.flushing = false;
        if (this.flushAgain) {
          this.flushAgain = false;
          await this.flushBuffer(true);
        }
      }
    })();

    return this.flushPromise;
  }

  async _handleDone(message) {
    if (this.state === 'done') return;
    if (message.jobId !== this.jobId) return;
    if (Number.isSafeInteger(message.size) && message.size !== this.size) {
      this._fail('The sender finished with a different package size.');
      return;
    }
    if (this.received !== this.size) {
      this._fail(`Transfer incomplete: received ${this.received} of ${this.size} bytes.`);
      return;
    }

    try {
      await this.flushBuffer(true);
      while (this.flushing) await this.flushPromise;
      await this.writer.close();
      if (this.writer.written !== this.size) {
        this._fail('The saved file is incomplete.');
        return;
      }
      this.state = 'done';
      this._sendAck();
      this.onDone?.(this.writer.getResult());
      this._sendControl({
        v: PROTOCOL_VERSION,
        type: 'complete',
        jobId: this.jobId,
        received: this.size,
        written: this.writer.written,
      });
    } catch (error) {
      this._fail(error?.message || 'Could not finish writing the package.', { send: true, abortWriter: false });
    }
  }

  async _handleCancel(reason) {
    this.state = 'canceled';
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    await this.writer.abort().catch(() => {});
    this.onCancel?.(reason);
  }

  async cancel(reason = 'Receiver canceled the transfer.', { notify = true } = {}) {
    if (notify) {
      this._sendControl({
        v: PROTOCOL_VERSION,
        type: 'cancel',
        jobId: this.jobId,
        reason,
      });
    }
    await this._handleCancel(reason);
  }

  async discard() {
    this.state = 'canceled';
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    try {
      await this.flushPromise;
    } catch {
      // The pending flush may fail if the connection is already gone.
    }
    await this.writer.abort().catch(() => {});
  }

  async _fail(message, { send = true, abortWriter = false } = {}) {
    if (this.state === 'error' || this.state === 'canceled') return;
    const text = String(message || 'The transfer failed.').slice(0, 300);
    this.state = 'error';
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (send) {
      this._sendControl({
        v: PROTOCOL_VERSION,
        type: 'error',
        jobId: this.jobId,
        message: text,
      });
    }
    if (abortWriter) await this.writer.abort().catch(() => {});
    this.onError?.(new TransferError('receiver-error', text));
  }

  async interrupt() {
    if (this.state !== 'receiving') return this.getResumeInfo();
    this._interrupted = true;
    this.state = 'paused';
    try {
      await this.flushBuffer(true);
      while (this.flushing) await this.flushPromise;
      await this.writer.close();
    } catch {
      // Keep the last durable offset even if the final flush fails.
    }
    this.onInterrupted?.(this.getResumeInfo());
    return this.getResumeInfo();
  }

  getResumeInfo() {
    return {
      jobId: this.jobId,
      name: this.name,
      size: this.size,
      received: this.received,
      written: this.writer.written,
    };
  }

  _sendAck() {
    this._sendControl({
      v: PROTOCOL_VERSION,
      type: 'ack',
      jobId: this.jobId,
      received: this.received,
      written: this.writer.written,
    });
  }

  _sendControl(message) {
    try {
      this.sendControl?.(message);
    } catch {
      // The connection may already be closed; resume or close will handle it.
    }
  }
}
