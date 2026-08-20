/**
 * Prosty logger z poziomami, znacznikiem czasu, kolorami w TTY
 * i opcjonalnym zapisem do pliku.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const COLOR: Record<LogLevel, string> = {
  debug: '\x1b[90m',
  info: '\x1b[36m',
  warn: '\x1b[33m',
  error: '\x1b[31m',
};
const RESET = '\x1b[0m';
const DIM = '\x1b[2m';

let minRank = RANK.info;
let logFile: string | null = null;
const useColor = process.stdout.isTTY === true;

export function configureLogger(options: { level?: LogLevel; file?: string | null }): void {
  if (options.level) minRank = RANK[options.level];
  if (options.file === null) {
    logFile = null;
    return;
  }
  if (options.file) {
    logFile = options.file;
    try {
      mkdirSync(dirname(logFile), { recursive: true });
    } catch {
      // brak praw do katalogu logow nie moze zabic procesu
      logFile = null;
    }
  }
}

function stamp(): string {
  const d = new Date();
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}

function serialize(extra: unknown): string {
  if (extra === undefined) return '';
  if (extra instanceof Error) return ` ${extra.stack ?? extra.message}`;
  if (typeof extra === 'string') return ` ${extra}`;
  try {
    return ` ${JSON.stringify(extra)}`;
  } catch {
    return ' [nieserializowalne]';
  }
}

function emit(level: LogLevel, scope: string, message: string, extra?: unknown): void {
  if (RANK[level] < minRank) return;

  const time = stamp();
  const tag = level.toUpperCase().padEnd(5);
  const line = `${time} ${tag} [${scope}] ${message}${serialize(extra)}`;

  const pretty = useColor
    ? `${DIM}${time}${RESET} ${COLOR[level]}${tag}${RESET} ${DIM}[${scope}]${RESET} ${message}${serialize(extra)}`
    : line;

  if (level === 'error' || level === 'warn') process.stderr.write(`${pretty}\n`);
  else process.stdout.write(`${pretty}\n`);

  if (logFile) {
    try {
      appendFileSync(logFile, `${line}\n`, 'utf8');
    } catch {
      // zapis do pliku jest best-effort
    }
  }
}

export interface Logger {
  debug(message: string, extra?: unknown): void;
  info(message: string, extra?: unknown): void;
  warn(message: string, extra?: unknown): void;
  error(message: string, extra?: unknown): void;
  child(childScope: string): Logger;
}

export function createLogger(scope: string): Logger {
  return {
    debug: (m, e) => emit('debug', scope, m, e),
    info: (m, e) => emit('info', scope, m, e),
    warn: (m, e) => emit('warn', scope, m, e),
    error: (m, e) => emit('error', scope, m, e),
    child: (childScope: string) => createLogger(`${scope}:${childScope}`),
  };
}
