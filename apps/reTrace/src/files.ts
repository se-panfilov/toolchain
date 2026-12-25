// File operations with explicit checks: size limits, regular files, no overwrite, atomic replacement.
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, readSync, realpathSync, renameSync, type Stats, statSync, unlinkSync, writeSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export const limits = { manuscript: 64 * 1024 * 1024, config: 4 * 1024 * 1024, registry: 256 * 1024 * 1024 } as const;

export class FileError extends Error {}

export function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

function code(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined;
}

export type TextFile = { path: string; text: string; bytes: Buffer; hash: string; stats: Stats };

/**
 * Read a UTF-8 text file. The file must be a regular file not larger than `limit` bytes.
 * With `noLink`, a symbolic link is rejected. The checks use the open file descriptor.
 */
export function readText(path: string, limit: number, label: string, noLink = false): TextFile {
  const absolute = resolve(path);
  // A FIFO or a device can block the open call. Check the type before the open. The descriptor check repeats it.
  let before: Stats;
  try {
    before = statSync(absolute);
  } catch (error) {
    if (code(error) === 'ENOENT') throw new FileError(`${label} не найден: ${absolute}`);
    throw new FileError(`Не удалось открыть ${label}: ${absolute} (${code(error) ?? 'ошибка'})`);
  }
  if (!before.isFile()) throw new FileError(`${label} должен быть обычным файлом: ${absolute}`);
  let fd: number;
  try {
    // O_NONBLOCK keeps a FIFO that replaced the file after the check from blocking. O_NOFOLLOW is not available on Windows. There, the lstat check below is the only link check.
    const flags = constants.O_RDONLY | (process.platform !== 'win32' ? constants.O_NONBLOCK | (noLink ? constants.O_NOFOLLOW : 0) : 0);
    fd = openSync(absolute, flags);
  } catch (error) {
    if (code(error) === 'ENOENT') throw new FileError(`${label} не найден: ${absolute}`);
    if (code(error) === 'ELOOP') throw new FileError(`${label} не должен быть символической ссылкой: ${absolute}`);
    throw new FileError(`Не удалось открыть ${label}: ${absolute} (${code(error) ?? 'ошибка'})`);
  }
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile()) throw new FileError(`${label} должен быть обычным файлом: ${absolute}`);
    if (noLink && lstatSync(absolute).isSymbolicLink()) throw new FileError(`${label} не должен быть символической ссылкой: ${absolute}`);
    if (stats.size > limit) throw new FileError(`${label} больше ${Math.floor(limit / 1024 / 1024)} МиБ: ${absolute}`);
    const bytes = Buffer.alloc(stats.size);
    let offset = 0;
    while (offset < bytes.length) {
      const read = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (read === 0) break;
      offset += read;
    }
    if (offset !== stats.size) throw new FileError(`${label} изменился во время чтения: ${absolute}`);
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      throw new FileError(`${label} не в кодировке UTF-8: ${absolute}`);
    }
    return { path: absolute, text, bytes, hash: sha256(bytes), stats };
  } finally {
    closeSync(fd);
  }
}

/** Return true when a path exists, including a broken symbolic link. */
export function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (code(error) === 'ENOENT') return false;
    throw error;
  }
}

/** The real path of a file that may not exist yet: the real parent directory and the file name. */
export function realTarget(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync(absolute);
  } catch {
    try {
      return join(realpathSync(dirname(absolute)), basename(absolute));
    } catch {
      return absolute;
    }
  }
}

/** Return true when two paths name the same file, or the same place for a file that does not exist yet. */
export function samePlace(a: string, b: string): boolean {
  const left = realTarget(a);
  const right = realTarget(b);
  if (left === right) return true;
  // Case-insensitive file systems (macOS, Windows) can give two spellings for one file.
  try {
    const x = lstatSync(left);
    const y = lstatSync(right);
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return process.platform !== 'linux' && left.toLowerCase() === right.toLowerCase();
  }
}

/** Check that a new file can be made: it does not exist, and its directory exists. */
export function checkNewFile(path: string, label: string): string {
  const absolute = resolve(path);
  if (exists(absolute)) throw new FileError(`${label} уже существует: ${absolute}. Перезапись не выполняется. Укажите другой путь.`);
  let parent: Stats;
  try {
    // A link to a directory is a valid parent, for example /tmp on macOS. The new file name itself is never followed.
    parent = statSync(dirname(absolute));
  } catch {
    throw new FileError(`Каталог для ${label} не найден: ${dirname(absolute)}`);
  }
  if (!parent.isDirectory()) throw new FileError(`Каталог для ${label} не найден: ${dirname(absolute)}`);
  return absolute;
}

function syncDirectory(directory: string): void {
  // Some platforms do not support fsync for a directory. The file data is already on disk.
  try {
    const fd = openSync(directory, constants.O_RDONLY);
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    /* Not supported. */
  }
}

function temporaryName(target: string): string {
  return join(dirname(target), `.${basename(target)}.retrace-${randomBytes(6).toString('hex')}.tmp`);
}

/** Write data to a new temporary file next to the target. Return its path. */
export function writeTemporary(target: string, data: string | Uint8Array, mode: number): string {
  const temporary = temporaryName(target);
  const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (process.platform !== 'win32' ? constants.O_NOFOLLOW : 0), mode);
  try {
    const buffer = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    let offset = 0;
    while (offset < buffer.length) offset += writeSync(fd, buffer, offset, buffer.length - offset);
    fsyncSync(fd);
  } catch (error) {
    closeSync(fd);
    unlinkSync(temporary);
    throw error;
  }
  closeSync(fd);
  return temporary;
}

/**
 * Give a temporary file its final name. The final name must not exist: a hard link fails on an
 * existing file or link, so no file is replaced. The temporary name is removed after the link.
 */
export function publishNew(temporary: string, target: string, label: string): void {
  try {
    linkSync(temporary, target);
  } catch (error) {
    if (code(error) === 'EEXIST') throw new FileError(`${label} уже существует: ${target}. Перезапись не выполняется.`);
    throw new FileError(`Не удалось создать ${label}: ${target} (${code(error) ?? 'ошибка'})`);
  }
  unlinkSync(temporary);
  syncDirectory(dirname(target));
}

/** Write a new file. Never replace an existing file. */
export function writeNew(target: string, data: string | Uint8Array, mode: number, label: string): void {
  const temporary = writeTemporary(target, data, mode);
  try {
    publishNew(temporary, target, label);
  } catch (error) {
    removeQuietly(temporary);
    throw error;
  }
}

export function removeQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    /* Already removed. */
  }
}

/**
 * Replace a file atomically. The current file must be a regular file with one link and the content
 * hash `expectedHash`. A different hash means that another program changed the file: nothing is written.
 */
export function replaceAtomic(target: string, data: string, expectedHash: string, label: string): void {
  const current = lstatSync(target);
  if (!current.isFile() || current.isSymbolicLink() || current.nlink !== 1) throw new FileError(`${label} должен быть обычным файлом без ссылок: ${target}`);
  const temporary = writeTemporary(target, data, current.mode & 0o777);
  try {
    const now = readFileSync(target);
    if (sha256(now) !== expectedHash) throw new FileError(`${label} изменён другой программой во время операции: ${target}. Ничего не записано. Повторите команду.`);
    renameSync(temporary, target);
  } catch (error) {
    removeQuietly(temporary);
    throw error;
  }
  syncDirectory(dirname(target));
}

export type Lock = { path: string; release: () => void };

const sleep = (ms: number): Promise<void> =>
  new Promise((done) => {
    setTimeout(done, ms);
  });

/**
 * Take an exclusive lock file `<target>.lock`. Wait up to `timeoutMs` when another process holds it.
 * A lock of a stopped process is not removed automatically: the error message tells the user what to do.
 */
export async function acquireLock(target: string, timeoutMs: number): Promise<Lock> {
  const path = `${target}.lock`;
  const token = randomBytes(8).toString('hex');
  const content = `${JSON.stringify({ tool: 'tx-retrace', pid: process.pid, host: hostname(), createdAt: new Date().toISOString(), token })}\n`;
  const deadline = Date.now() + timeoutMs;
  let delay = 20;
  for (;;) {
    try {
      const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (process.platform !== 'win32' ? constants.O_NOFOLLOW : 0), 0o600);
      try {
        writeSync(fd, content);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      break;
    } catch (error) {
      if (code(error) !== 'EEXIST') throw new FileError(`Не удалось создать файл блокировки ${path} (${code(error) ?? 'ошибка'}).`);
      if (Date.now() >= deadline) throw new FileError(lockMessage(path));
      await sleep(delay + Math.floor(Math.random() * delay));
      delay = Math.min(delay * 2, 250);
    }
  }
  return {
    path,
    release: () => {
      // Remove only our own lock file.
      try {
        if (readFileSync(path, 'utf8') === content) unlinkSync(path);
      } catch {
        /* Already removed. */
      }
    }
  };
}

function lockMessage(path: string): string {
  let owner = '';
  try {
    const data = JSON.parse(readFileSync(path, 'utf8')) as { pid?: unknown; host?: unknown; createdAt?: unknown };
    const pid = typeof data.pid === 'number' ? data.pid : undefined;
    let state = '';
    if (pid !== undefined && data.host === hostname()) {
      try {
        process.kill(pid, 0);
        state = ' Процесс работает.';
      } catch (error) {
        state = code(error) === 'ESRCH' ? ' Процесс не найден.' : '';
      }
    }
    owner = ` Блокировку создал процесс ${String(pid)} (${String(data.host)}, ${String(data.createdAt)}).${state}`;
  } catch {
    /* Unreadable lock file. */
  }
  return `Реестр занят другой операцией: ${path}.${owner} Если tx-retrace сейчас не работает, удалите файл блокировки вручную и повторите команду.`;
}
