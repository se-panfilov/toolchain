#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { stdin, stdout } from 'node:process';
import { pathToFileURL } from 'node:url';

import { type CleanOptions, type GenerateOptions, type IdentifyOptions, runClean, runGenerate, runIdentify, runStatus, type Say, type StatusOptions } from '@reTrace/flows';
import { PromptCancelled, TerminalPrompts, terminalStyle } from '@reTrace/prompts';

// Paths, recipients, and file text can contain terminal control characters.
export function safe(value: unknown): string {
  return String(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (ch) => (ch === '\n' ? ch : '?'));
}

export const helpText = `reTrace — индивидуальные экземпляры манускрипта Markdown и поиск источника копии.
Node.js 24.12+. Работает локально, без сети.

Запуск:
  tx-retrace                               Меню команд.
  tx-retrace generate ФАЙЛ.md [параметры]  Создать экземпляр для получателя.
  tx-retrace identify ФАЙЛ [параметры]     Найти экземпляр, которому соответствует текст.
  tx-retrace clean ФАЙЛ.md [параметры]     Удалить разметку retrace, сохранить исходный текст.
  tx-retrace status ФАЙЛ.md [параметры]    Проверить манускрипт, конфигурацию и реестр.

Параметры generate:
  --config ПУТЬ          Конфигурация YAML (по умолчанию retrace.yml).
  --registry ПУТЬ        Реестр JSON (по умолчанию retrace-registry.json).
  --recipient ТЕКСТ      Получатель: имя, email или псевдоним.
  --book-version ВЕРСИЯ  Версия произведения, например 1.2.0. Необязательно.
  --output ПУТЬ          Выходной файл .md (по умолчанию рядом с манускриптом).
  --no-notice            Не добавлять предупреждение, удалить его маркер.
  --create-registry      Создать реестр, если его нет.
  --allow-disjoint-control-points
                         Разрешить набор КТ без общих ID с реестром: начало
                         нового набора после переработки произведения.
  --dry-run              Показать план без записи файлов и реестра.
  -y, --yes              Без вопросов. Нужны ФАЙЛ и --recipient.

Параметры identify:
  --registry ПУТЬ        Реестр JSON (по умолчанию retrace-registry.json).

Параметры clean:
  --output ПУТЬ          Выходной файл .md (по умолчанию ФАЙЛ-clean.md).
  --dry-run              Проверить разметку без записи файла.
  -y, --yes              Без вопросов.

Параметры status:
  --config ПУТЬ, --registry ПУТЬ — как у generate. status ничего не записывает.

Общие параметры:
  --version              Версия программы.
  --help                 Справка.

Существующие файлы не перезаписываются. Манускрипт не изменяется.
Без TTY generate работает только с --yes; результат (путь файла) выводится в stdout.
Подробности: README.md пакета.`;

function version(): string {
  for (const relative of ['../../package.json', '../package.json']) {
    const url = new URL(relative, import.meta.url);
    if (!existsSync(url)) continue;
    const manifest = JSON.parse(readFileSync(url, 'utf8')) as { name?: unknown; version?: unknown };
    if (manifest.name === 'tx-retrace' && typeof manifest.version === 'string') return manifest.version;
  }
  return 'неизвестно';
}

export type Command =
  | { name: 'menu' }
  | { name: 'help' }
  | { name: 'version' }
  | { name: 'generate'; options: GenerateOptions }
  | { name: 'identify'; options: IdentifyOptions }
  | { name: 'clean'; options: CleanOptions }
  | { name: 'status'; options: StatusOptions };

type CommandName = 'generate' | 'identify' | 'clean' | 'status';
const commandNames: readonly CommandName[] = ['generate', 'identify', 'clean', 'status'];

const valueOptions: Record<CommandName, Record<string, string>> = {
  generate: { '--config': 'config', '--registry': 'registry', '--recipient': 'recipient', '--book-version': 'bookVersion', '--output': 'output' },
  identify: { '--registry': 'registry' },
  clean: { '--output': 'output' },
  status: { '--config': 'config', '--registry': 'registry' }
};
const flagOptions: Record<CommandName, Record<string, string>> = {
  generate: { '--no-notice': 'noNotice', '--create-registry': 'createRegistry', '--allow-disjoint-control-points': 'allowDisjoint', '--dry-run': 'dryRun', '--yes': 'yes' },
  identify: {},
  clean: { '--dry-run': 'dryRun', '--yes': 'yes' },
  status: {}
};

export function emptyGenerate(): GenerateOptions {
  return {
    input: undefined,
    config: undefined,
    registry: undefined,
    recipient: undefined,
    bookVersion: undefined,
    output: undefined,
    notice: true,
    createRegistry: false,
    allowDisjoint: false,
    dryRun: false,
    yes: false
  };
}

/**
 * Read the arguments. Accept `--name value` and `--name=value`. Reject repeated, unknown, and empty
 * options. A value that starts with `--` needs the `--name=value` form.
 */
export function parseArguments(args: readonly string[]): Command {
  if (args.length === 0) return { name: 'menu' };
  if (args.includes('--help') || args.includes('-h')) return { name: 'help' };
  if (args.length === 1 && (args[0] === '--version' || args[0] === '-v')) return { name: 'version' };
  const name = commandNames.find((item) => item === args[0]);
  if (!name) throw new Error(`Неизвестная команда: ${args[0] ?? ''}. Используйте --help.`);
  const values: Record<string, string | undefined> = {};
  const flags = new Set<string>();
  const seen = new Set<string>();
  let input: string | undefined;
  let options = true;
  const rest = args.slice(1);
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] ?? '';
    if (options && arg === '--') {
      options = false;
      continue;
    }
    if (!options || !arg.startsWith('-') || arg === '-') {
      if (input !== undefined) throw new Error('Укажите один файл.');
      if (arg === '') throw new Error('Пустой путь к файлу.');
      input = arg;
      continue;
    }
    const at = arg.indexOf('=');
    const raw = at === -1 ? arg : arg.slice(0, at);
    const option = raw === '-y' ? '--yes' : raw;
    if (seen.has(option)) throw new Error(`Параметр указан повторно: ${raw}`);
    seen.add(option);
    const key = valueOptions[name][option];
    if (key !== undefined) {
      const value = at === -1 ? rest[++i] : arg.slice(at + 1);
      if (value === undefined || value === '' || (at === -1 && value.startsWith('--'))) throw new Error(`Нет значения для ${raw}.`);
      values[key] = value;
      continue;
    }
    const flag = flagOptions[name][option];
    if (flag !== undefined && at === -1) {
      flags.add(flag);
      continue;
    }
    throw new Error(`Неизвестный параметр для ${name}: ${raw}. Используйте --help.`);
  }
  if (name === 'generate') {
    const result: GenerateOptions = {
      ...emptyGenerate(),
      input,
      config: values.config,
      registry: values.registry,
      recipient: values.recipient,
      bookVersion: values.bookVersion,
      output: values.output,
      notice: !flags.has('noNotice'),
      createRegistry: flags.has('createRegistry'),
      allowDisjoint: flags.has('allowDisjoint'),
      dryRun: flags.has('dryRun'),
      yes: flags.has('yes')
    };
    if (result.yes && (result.input === undefined || result.recipient === undefined)) throw new Error('С --yes укажите ФАЙЛ и --recipient.');
    return { name, options: result };
  }
  if (name === 'identify') return { name, options: { input, registry: values.registry } };
  if (name === 'clean') return { name, options: { input, output: values.output, dryRun: flags.has('dryRun'), yes: flags.has('yes') } };
  return { name, options: { input, config: values.config, registry: values.registry } };
}

export function checkRuntime(node = process.versions.node): void {
  const [major = 0, minor = 0] = node.split('.').map(Number);
  if (major < 24 || (major === 24 && minor < 12)) throw new Error('Требуется Node.js 24.12 или новее.');
}

function printer(stream: NodeJS.WriteStream): Say {
  const colors = terminalStyle(stream);
  return (text, tone = 'plain') => {
    stream.write(`${colors[tone](safe(text))}\n`);
  };
}

async function main(): Promise<void> {
  let command = parseArguments(process.argv.slice(2));
  if (command.name === 'help') {
    stdout.write(`${safe(helpText)}\n`);
    return;
  }
  if (command.name === 'version') {
    stdout.write(`${version()}\n`);
    return;
  }
  checkRuntime();
  const tty = Boolean(stdin.isTTY && stdout.isTTY);
  if (command.name === 'menu') {
    if (!tty) throw new Error('Нужен интерактивный терминал (TTY). Используйте --help.');
    const prompts = new TerminalPrompts();
    try {
      const choice = await prompts.select('Что сделать?', ['Создать экземпляр (generate)', 'Найти источник копии (identify)', 'Очистить разметку (clean)', 'Проверить состояние (status)'], 0);
      const name = commandNames[choice] ?? 'status';
      command = name === 'generate' ? { name, options: emptyGenerate() } : parseArguments([name]);
    } finally {
      prompts.close();
    }
  }
  if (command.name === 'generate') {
    if (!command.options.yes && !tty) throw new Error('Нужен интерактивный терминал (TTY) или параметр --yes.');
  }
  // Without questions, stdout gets only the result paths. Messages go to stderr.
  const unattended = (command.name === 'generate' || command.name === 'clean') && (command.options.yes || !tty);
  const say = printer(unattended ? process.stderr : stdout);
  const emit = (line: string): void => {
    stdout.write(`${safe(line)}\n`);
  };
  const interactive = tty && !(command.name === 'generate' || command.name === 'clean' ? command.options.yes : false);
  const prompts = interactive ? new TerminalPrompts() : undefined;
  try {
    if (command.name === 'generate') await runGenerate(command.options, prompts, say, unattended ? emit : () => undefined);
    else if (command.name === 'clean') await runClean(command.options, prompts, say, unattended ? emit : () => undefined);
    else if (command.name === 'identify') await runIdentify(command.options, prompts, say);
    else if (command.name === 'status') {
      const report = await runStatus(command.options, prompts, say);
      if (report.errors.length) process.exitCode = 1;
    }
  } finally {
    prompts?.close();
  }
}

// An npm bin can be a symbolic link. Compare the real paths.
let entry = '';
try {
  if (process.argv[1]) entry = pathToFileURL(realpathSync(process.argv[1])).href;
} catch {
  /* Import from stdin or eval. */
}
if (import.meta.url === entry) {
  const style = terminalStyle(process.stderr);
  // A closed pipe, for example `| head`, ends the output without a stack trace.
  for (const stream of [process.stdout, process.stderr])
    stream.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE') throw error;
      process.exitCode ??= 0;
    });
  main().catch((error: unknown) => {
    if (error instanceof PromptCancelled) {
      process.stderr.write(`${style.muted('Отменено.')}\n`);
      process.exitCode = 130;
    } else {
      process.stderr.write(`${style.error(safe(`Ошибка: ${error instanceof Error ? error.message : String(error)}`))}\n`);
      process.exitCode = 1;
    }
  });
}
