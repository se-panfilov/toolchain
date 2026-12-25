// Shared synthetic fixtures for the reTrace tests. All texts are invented test data.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { TestContext } from 'vitest';

export const cli = fileURLToPath(new URL('../dist/src/cli.js', import.meta.url));

export function workspace(t: TestContext): string {
  // The real path: on macOS the temporary directory is a link to /private, and the CLI prints real paths.
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'tx-retrace-test-')));
  t.onTestFinished(() => {
    rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

export type Result = { status: number | null; stdout: string; stderr: string };

export function run(args: readonly string[], cwd: string): Result {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NO_COLOR: '1' }, timeout: 120000 });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

export function runAsync(args: readonly string[], cwd: string): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NO_COLOR: '1' } });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (status) => {
      resolve({ status, stdout, stderr });
    });
  });
}

/** A control point of a synthetic manuscript: its original text and its alternative texts. */
export type PointFixture = { id: string; original: string; texts: string[]; withOriginal?: boolean };

export const fourPoints: PointFixture[] = [
  { id: '1', original: 'She looked at him gloomily.', texts: ['She sighed, looking out of the window.', 'She crossed her arms.', 'She shook her head.'] },
  {
    id: '2',
    original: 'An old hunting bow hung on the wall.',
    texts: ['An old deer head hung on the wall.', 'A pair of rusty horseshoes decorated the wall.', 'Bunches of dried herbs hung under the ceiling.']
  },
  { id: '3', original: 'He smiled a little.', texts: ['He grinned a bit.', 'He smirked slightly.', 'A smile flickered at the corners of his lips.'] },
  { id: '4', original: 'It got dark outside.', texts: ['Dusk was falling outside.', 'Twilight was already thickening.', 'The last rays of the sun vanished behind the roofs.'] }
];

/** A small space: 2 × 3 × 2 = 12 combinations, 11 without the reserved original combination. */
export const smallPoints: PointFixture[] = [
  { id: 'a', original: 'The kettle whistled in the kitchen.', texts: ['The kettle sang in the kitchen.'] },
  { id: 'b', original: 'A grey cat slept on the windowsill.', texts: ['A ginger cat slept on the windowsill.', 'A black cat dozed by the stove.'] },
  { id: 'c', original: 'Rain tapped on the glass.', texts: ['Snow fell past the glass.'] }
];

/** Make a manuscript with paragraphs of filler text around each control point. */
export function manuscriptText(points: readonly PointFixture[], notice = true): string {
  const parts = ['# Chapter One', ''];
  if (notice) parts.push('<!-- retrace:notice -->', '');
  points.forEach((point, index) => {
    parts.push(`Paragraph ${index + 1} begins with plain words that stay the same in every copy.`, '');
    parts.push(`The scene continues. <!-- retrace:ct:${point.id}:start -->${point.original}<!-- retrace:ct:${point.id}:end --> Then the story goes on, line ${index + 1}.`, '');
  });
  parts.push('The end.', '');
  return parts.join('\n');
}

export function configText(points: readonly PointFixture[], notice: string | null = 'This copy is for {{recipient}} only.'): string {
  const lines = ['schemaVersion: 1', ''];
  if (notice !== null) lines.push(`notice: ${JSON.stringify(notice)}`, '');
  lines.push('controlPoints:');
  for (const point of points) {
    lines.push(`  ${JSON.stringify(point.id)}:`);
    if (point.withOriginal !== false) lines.push('    - original: true');
    for (const text of point.texts) lines.push(`    - text: ${JSON.stringify(text)}`);
  }
  return `${lines.join('\n')}\n`;
}

export function setup(directory: string, points: readonly PointFixture[] = fourPoints, options: { notice?: string | null; markerNotice?: boolean } = {}): void {
  writeFileSync(join(directory, 'book.md'), manuscriptText(points, options.markerNotice ?? true));
  writeFileSync(join(directory, 'retrace.yml'), configText(points, options.notice === undefined ? 'This copy is for {{recipient}} only.' : options.notice));
}

export type RegistryFile = {
  copies: { copyId: string; recipient: string; bookVersion: string | null; status: string; output: string; outputHash: string; sourceHash: string; fingerprint: { id: string; text: string }[] }[];
};

export function readRegistry(directory: string, name = 'retrace-registry.json'): RegistryFile {
  return JSON.parse(readFileSync(join(directory, name), 'utf8')) as RegistryFile;
}

/** A fingerprint as one comparable string. */
export function key(copy: RegistryFile['copies'][number]): string {
  return copy.fingerprint.map((entry) => `${entry.id}=${entry.text}`).join('|');
}

/** A snapshot of all file names and contents of a directory. */
export function snapshot(directory: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(directory)
      .sort()
      .map((name) => [name, readFileSync(join(directory, name), 'utf8')])
  );
}

export function generate(directory: string, recipient: string, extra: readonly string[] = []): Result {
  return run(['generate', 'book.md', '--recipient', recipient, '--yes', '--create-registry', ...extra], directory);
}
