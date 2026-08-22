/**
 * Wspolne atrapy dla testow.
 *
 * Dwie rzeczy powtarzaja sie w kazdym pliku: logger, ktory nie zasmieca
 * wyjscia testow, i katalog tymczasowy sprzatany po tescie. Trzecia to
 * `fakeEnv`, bo prawdziwe `loadEnv()` czyta plik .env z dysku, a testy musza
 * dawac ten sam wynik na maszynie z konfiguracja i bez niej.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, type TestContext } from 'node:test';
import type { Env } from '../../src/config/env.js';
import type { Logger } from '../../src/util/logger.js';
import type { Playlist } from '../../src/types.js';

/** Logger milczacy, ale zapamietujacy, co zostalo powiedziane. */
export interface RecordingLogger extends Logger {
  /** Linie w formacie "poziom: tresc", do asercji o tym, co trafilo do logu. */
  readonly lines: string[];
  /** Czy ktorakolwiek linia zawiera podany fragment. */
  has(fragment: string): boolean;
}

export function stubLogger(): RecordingLogger {
  const lines: string[] = [];

  const make = (scope: string): RecordingLogger => {
    const record = (level: string) => (message: string, extra?: unknown) => {
      lines.push(`${level}: [${scope}] ${message}${extra === undefined ? '' : ` ${String(extra)}`}`);
    };

    return {
      lines,
      has: (fragment: string) => lines.some((line) => line.includes(fragment)),
      debug: record('debug'),
      info: record('info'),
      warn: record('warn'),
      error: record('error'),
      child: (childScope: string) => make(`${scope}:${childScope}`),
    };
  };

  return make('test');
}

/**
 * Trzyma petle zdarzen przy zyciu do konca pliku testowego.
 *
 * Program konsekwentnie odpina swoje timery (`unref`), zeby czekanie nigdy
 * nie przedluzalo zycia procesu. W normalnej pracy jest to zaleta, ale
 * w tescie oznacza petle zdarzen, ktora pustoszeje w trakcie `await` -
 * runner uznaje wtedy test za wiszacy i przerywa go komunikatem
 * "Promise resolution is still pending". Jeden zwykly, nieodpiety timer
 * wystarczy, zeby proces dotrwal do konca testow.
 *
 * Wywolywac na poczatku plikow testowych, ktore czekaja na cokolwiek.
 */
export function keepEventLoopAwake(): void {
  const timer = setInterval(() => {}, 1_000);
  after(() => clearInterval(timer));
}

/** Katalog tymczasowy kasowany automatycznie po zakonczeniu testu. */
export function tempDir(t: TestContext, prefix = 'swb-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * Wartosci konfiguracji uzywane przez harmonogram.
 * Odpowiadaja domyslnym z .env.example, zerowy jitter czyni testy powtarzalnymi.
 */
const ENV_DEFAULTS = {
  QUIET_HOURS_START: '01:30',
  QUIET_HOURS_END: '08:20',
  QUIET_HOURS_JITTER_MINUTES: 0,
  ACTIVE_HOURS_ENABLED: false,
  ACTIVE_HOURS_START: '00:00',
  ACTIVE_HOURS_END: '08:00',
  ACTIVE_HOURS_JITTER_MINUTES: 0,
  SESSION_MIN_MINUTES: 35,
  SESSION_MAX_MINUTES: 110,
  BREAK_MIN_MINUTES: 7,
  BREAK_MAX_MINUTES: 40,
  LONG_BREAK_EVERY_SESSIONS: 4,
  LONG_BREAK_MIN_MINUTES: 70,
  LONG_BREAK_MAX_MINUTES: 180,
  DAILY_MAX_LISTEN_MINUTES: 600,
  NO_REPEAT_WINDOW: 1,
  quietStartMinute: 90,
  quietEndMinute: 500,
  activeStartMinute: 0,
  activeEndMinute: 480,
};

/**
 * Konfiguracja na potrzeby testu.
 *
 * Celowo nie jest pelnym `Env` - ma tylko pola, ktorych uzywa testowany kod.
 * Gdyby ktores zostalo pominiete, test wywroci sie na `undefined`, i o to
 * chodzi: milczace przejscie oznaczaloby, ze test nie sprawdza tego, co mysli.
 */
export function fakeEnv(overrides: Partial<Env> = {}): Env {
  return { ...ENV_DEFAULTS, ...overrides } as unknown as Env;
}

/** Playlista po walidacji, gotowa do podania pickerowi. */
export function fakePlaylist(id: string, weight: number, name = id): Playlist {
  return {
    id,
    name,
    url: `https://open.spotify.com/playlist/${id}`,
    chance: weight * 100,
    enabled: weight > 0,
    weight,
    effectiveChance: Number((weight * 100).toFixed(2)),
  };
}

/** Data lokalna z podanej godziny dzisiejszej doby, skrot dla czytelnosci. */
export function atLocalTime(hours: number, minutes = 0, day = new Date()): Date {
  const date = new Date(day);
  date.setHours(hours, minutes, 0, 0);
  return date;
}
