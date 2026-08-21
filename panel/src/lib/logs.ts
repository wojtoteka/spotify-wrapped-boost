/**
 * Podglad pliku logu i stanu z katalogu data/.
 *
 * Plik logu potrafi urosnac do setek megabajtow, wiec nigdy nie wczytujemy go
 * w calosci, czytamy wylacznie ostatni kawalek i z niego wycinamy linie.
 */
import 'server-only';
import { open, stat, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { panelEnv } from './env';

/** Ile bajtow od konca pliku wystarcza na kilkaset linii logu. */
const TAIL_BYTES = 256 * 1024;

export interface LogLine {
  raw: string;
  time: string;
  level: string;
  scope: string;
  message: string;
}

/** Rozklada linie w formacie "2026-08-20 21:15:03 INFO  [scope] tresc". */
function parseLine(raw: string): LogLine {
  const match = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\s+(\w+)\s+\[([^\]]+)\]\s+(.*)$/s.exec(raw);
  if (!match) return { raw, time: '', level: 'info', scope: '', message: raw };

  return {
    raw,
    time: match[1] as string,
    level: (match[2] as string).toLowerCase(),
    scope: match[3] as string,
    message: match[4] as string,
  };
}

/** Ostatnie `limit` linii pliku logu, od najnowszej. */
export async function readLogTail(limit = 300): Promise<LogLine[]> {
  let handle;
  try {
    const info = await stat(panelEnv.logFile);
    handle = await open(panelEnv.logFile, 'r');

    const length = Math.min(TAIL_BYTES, info.size);
    const position = Math.max(0, info.size - length);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, position);

    const text = buffer.toString('utf8');
    // pierwsza linia po odczycie od srodka pliku bywa ucieta, pomijamy ja
    const lines = text.split('\n').slice(position > 0 ? 1 : 0);

    return lines
      .filter((line) => line.trim().length > 0)
      .slice(-limit)
      .reverse()
      .map(parseLine);
  } catch {
    return [];
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export interface StateFile {
  day: string;
  listenedMinutesToday: number;
  sessionsToday: number;
  sessionsTotal: number;
  recentPlaylistIds: string[];
  quietStartMinute: number | null;
  quietEndMinute: number | null;
  activeStartMinute: number | null;
  activeEndMinute: number | null;
  updatedAt: string;
}

/** Zawartosc data/state.json, to, czym worker faktycznie sie kieruje. */
export async function readStateFile(): Promise<StateFile | null> {
  try {
    const raw = await readFile(resolve(panelEnv.dataDir, 'state.json'), 'utf8');
    return JSON.parse(raw) as StateFile;
  } catch {
    return null;
  }
}

/** Rozmiar pliku logu w megabajtach, przydatny sygnal, ze czas na rotacje. */
export async function logFileSizeMb(): Promise<number | null> {
  try {
    const info = await stat(panelEnv.logFile);
    return Number((info.size / (1024 * 1024)).toFixed(2));
  } catch {
    return null;
  }
}
