import { makeZip } from '../vendor/client-zip.js';
import { APP_CONFIG } from './config.js';
import {
  randomToken,
  sanitizeFileName,
  sanitizeRelativePath,
  formatBytes,
} from './utils.js';

export class PackageError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PackageError';
    this.code = code;
  }
}

export function canUseOpfs() {
  return Boolean(navigator.storage?.getDirectory);
}

export async function getStorageEstimate() {
  try {
    return await navigator.storage.estimate();
  } catch {
    return null;
  }
}

async function readDirectoryEntries(reader) {
  const entries = [];
  for (;;) {
    const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) break;
    entries.push(...batch);
  }
  return entries;
}

async function walkEntry(entry, basePath, output) {
  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    const path = sanitizeRelativePath(basePath ? `${basePath}/${file.name}` : file.name);
    if (!path) return;
    output.files.push({ path, file, lastModified: file.lastModified });
    output.totalBytes += file.size;
    output.fileCount += 1;
    if (output.fileCount > APP_CONFIG.maxFilesPerPackage) {
      throw new PackageError(
        'too-many-files',
        `A package can contain at most ${APP_CONFIG.maxFilesPerPackage} files.`,
      );
    }
    if (output.totalBytes > APP_CONFIG.maxPackageSize) {
      throw new PackageError(
        'too-large',
        `A package can be at most ${formatBytes(APP_CONFIG.maxPackageSize)}.`,
      );
    }
    return;
  }

  if (!entry.isDirectory) return;
  const dirPath = sanitizeRelativePath(basePath ? `${basePath}/${entry.name}` : entry.name);
  output.hasFolder = true;
  const reader = entry.createReader();
  let children;
  try {
    children = await readDirectoryEntries(reader);
  } catch {
    output.warnings.push(`Could not read folder "${dirPath || entry.name}".`);
    return;
  }
  if (!children.length) {
    output.emptyDirs.push(`${dirPath || entry.name}/`);
    return;
  }
  for (const child of children) {
    await walkEntry(child, dirPath, output);
  }
}

function emptyOutput() {
  return {
    files: [],
    emptyDirs: [],
    warnings: [],
    totalBytes: 0,
    fileCount: 0,
    hasFolder: false,
  };
}

function dedupePaths(output) {
  const used = new Set();
  const files = [];
  for (const entry of output.files) {
    let path = sanitizeRelativePath(entry.path) || sanitizeFileName(entry.file.name);
    if (used.has(path)) {
      const dot = path.lastIndexOf('.');
      const base = dot > 0 ? path.slice(0, dot) : path;
      const ext = dot > 0 ? path.slice(dot) : '';
      let index = 2;
      while (used.has(`${base} (${index})${ext}`)) index += 1;
      path = `${base} (${index})${ext}`;
    }
    used.add(path);
    files.push({ ...entry, path });
  }

  const emptyDirs = [];
  for (const rawDir of output.emptyDirs) {
    let path = sanitizeRelativePath(rawDir);
    if (!path) continue;
    if (used.has(path)) continue;
    used.add(path);
    emptyDirs.push(`${path}/`);
  }

  return { ...output, files, emptyDirs };
}

export async function collectFromDrop(dataTransfer) {
  const output = emptyOutput();
  const items = Array.from(dataTransfer?.items || []);
  for (const item of items) {
    if (item.kind !== 'file') continue;
    const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
    if (entry) {
      try {
        await walkEntry(entry, '', output);
      } catch (error) {
        if (error instanceof PackageError) throw error;
        output.warnings.push(`Could not read "${item.getAsFile()?.name || 'one item'}".`);
      }
      continue;
    }
    const file = item.getAsFile();
    if (!file) continue;
    output.files.push({ path: sanitizeFileName(file.name), file, lastModified: file.lastModified });
    output.totalBytes += file.size;
    output.fileCount += 1;
    if (output.fileCount > APP_CONFIG.maxFilesPerPackage) {
      throw new PackageError(
        'too-many-files',
        `A package can contain at most ${APP_CONFIG.maxFilesPerPackage} files.`,
      );
    }
    if (output.totalBytes > APP_CONFIG.maxPackageSize) {
      throw new PackageError(
        'too-large',
        `A package can be at most ${formatBytes(APP_CONFIG.maxPackageSize)}.`,
      );
    }
  }
  const result = dedupePaths(output);
  assertNotEmpty(result);
  return result;
}

export function collectFromFileList(fileList, { folder = false } = {}) {
  const output = emptyOutput();
  output.hasFolder = folder;
  for (const file of Array.from(fileList || [])) {
    const rawPath = folder ? file.webkitRelativePath || file.name : file.name;
    const path = sanitizeRelativePath(rawPath) || sanitizeFileName(file.name);
    output.files.push({ path, file, lastModified: file.lastModified });
    output.totalBytes += file.size;
    output.fileCount += 1;
    if (output.fileCount > APP_CONFIG.maxFilesPerPackage) {
      throw new PackageError(
        'too-many-files',
        `A package can contain at most ${APP_CONFIG.maxFilesPerPackage} files.`,
      );
    }
    if (output.totalBytes > APP_CONFIG.maxPackageSize) {
      throw new PackageError(
        'too-large',
        `A package can be at most ${formatBytes(APP_CONFIG.maxPackageSize)}.`,
      );
    }
  }
  const result = dedupePaths(output);
  assertNotEmpty(result);
  return result;
}

function assertNotEmpty(output) {
  if (!output.files.length && !output.emptyDirs.length) {
    throw new PackageError('empty', 'That selection is empty.');
  }
}

function packageRootName(output) {
  const firstPaths = new Set(output.files.map((entry) => entry.path.split('/')[0]));
  const dirRoots = new Set(output.emptyDirs.map((entry) => entry.split('/')[0]));
  const roots = new Set([...firstPaths, ...dirRoots]);
  if (output.hasFolder && roots.size === 1) {
    return [...roots][0];
  }
  return `p2p-drop-${new Date().toISOString().slice(0, 10)}`;
}

function toTrackedStream(file, onBytes, signal) {
  const reader = file.stream().getReader();
  return new ReadableStream({
    async pull(controller) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        controller.error(new DOMException('Aborted', 'AbortError'));
        return;
      }
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        onBytes(value.byteLength);
        controller.enqueue(value);
      } catch (error) {
        controller.error(error);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

export async function buildZipPackage({
  files,
  emptyDirs = [],
  name,
  onProgress,
  signal,
}) {
  if (!canUseOpfs()) {
    throw new PackageError(
      'opfs-unavailable',
      'This browser cannot build folder ZIPs because origin-private storage is unavailable.',
    );
  }

  const totalBytes = files.reduce((sum, entry) => sum + entry.file.size, 0);
  const estimate = await getStorageEstimate();
  if (estimate?.quota && estimate?.usage != null) {
    const free = estimate.quota - estimate.usage;
    if (free < totalBytes * 1.05 + 8 * 1024 * 1024) {
      throw new PackageError(
        'quota',
        `Not enough browser storage to build this ZIP. About ${formatBytes(totalBytes)} is needed.`,
      );
    }
  }

  try {
    await navigator.storage?.persist?.();
  } catch {
    // Persistence is optional.
  }

  const root = await navigator.storage.getDirectory();
  const opfsName = `${APP_CONFIG.opfsPrefix}${Date.now()}-${randomToken().slice(0, 8)}.zip`;
  const handle = await root.getFileHandle(opfsName, { create: true });
  const writable = await handle.createWritable();
  let readBytes = 0;
  let lastProgressAt = 0;

  const inputs = [];
  for (const entry of files.sort((a, b) => a.path.localeCompare(b.path))) {
    inputs.push({
      name: entry.path,
      lastModified: new Date(entry.lastModified || Date.now()),
      input: toTrackedStream(entry.file, (bytes) => {
        readBytes += bytes;
        const now = performance.now();
        if (now - lastProgressAt > 120 || readBytes === totalBytes) {
          lastProgressAt = now;
          onProgress?.({ readBytes, totalBytes });
        }
      }, signal),
    });
  }
  for (const dir of emptyDirs.sort()) {
    inputs.push({ name: dir.endsWith('/') ? dir : `${dir}/`, lastModified: new Date() });
  }

  try {
    const zipStream = makeZip(inputs, { buffersAreUTF8: true });
    await zipStream.pipeTo(writable);
    const file = await handle.getFile();
    if (file.size > APP_CONFIG.maxPackageSize) {
      await root.removeEntry(opfsName).catch(() => {});
      throw new PackageError(
        'too-large',
        `The ZIP is larger than the ${formatBytes(APP_CONFIG.maxPackageSize)} package limit.`,
      );
    }
    const zipName = `${sanitizeFileName(name || packageRootName({ files, emptyDirs, hasFolder: true }))}.zip`;
    return {
      id: randomToken(),
      name: zipName,
      mime: 'application/zip',
      size: file.size,
      file,
      isZip: true,
      fileCount: files.length,
      sourceBytes: totalBytes,
      opfsName,
      cleanup: () => root.removeEntry(opfsName).catch(() => {}),
    };
  } catch (error) {
    await writable.abort().catch(() => {});
    await root.removeEntry(opfsName).catch(() => {});
    if (error?.name === 'AbortError') throw error;
    if (error instanceof PackageError) throw error;
    throw new PackageError(
      'zip-failed',
      error?.message || 'Could not build the ZIP in browser storage.',
    );
  }
}

export async function cleanupOpfs() {
  if (!canUseOpfs()) return;
  try {
    const root = await navigator.storage.getDirectory();
    const maxAge = 24 * 60 * 60 * 1000;
    for await (const [name] of root.entries()) {
      if (!name.startsWith(APP_CONFIG.opfsPrefix)) continue;
      const match = name.slice(APP_CONFIG.opfsPrefix.length).match(/^(\d+)-/);
      if (match) {
        const age = Date.now() - Number(match[1]);
        if (Number.isFinite(age) && age < maxAge) continue;
      }
      await root.removeEntry(name, { recursive: true }).catch(() => {});
    }
  } catch {
    // Storage cleanup is best effort.
  }
}

export async function removeOpfsFile(name) {
  if (!name || !canUseOpfs()) return;
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(name).catch(() => {});
  } catch {
    // Best effort.
  }
}

export { packageRootName };
