/**
 * Operacje na czasie: przerywalne czekanie, formatowanie i logika godzin ciszy.
 */

export const SECOND = 1_000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/**
 * Czekanie, ktore da sie przerwac sygnalem AbortSignal.
 * Nie rzuca wyjatkiem przy przerwaniu, konczy sie po prostu wczesniej,
 * a wywolujacy sprawdza `signal.aborted`.
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.resolve();

  return new Promise<void>((resolve) => {
    const timer = setTimeout(finish, ms);
    // timer nie moze trzymac procesu przy zyciu dluzej niz to konieczne
    timer.unref?.();

    function finish(): void {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    }

    signal?.addEventListener('abort', finish, { once: true });
  });
}

/**
 * Dlugie czekanie pociete na kawalki po maksymalnie `chunkMs`.
 * Dzieki temu zegar systemowy przestawiony w trakcie snu (albo uspienie VPS-a)
 * nie powoduje, ze program budzi sie kilka godzin za pozno.
 */
export async function sleepUntil(
  targetTimestamp: number,
  signal?: AbortSignal,
  chunkMs: number = 5 * MINUTE,
): Promise<void> {
  while (!signal?.aborted) {
    const remaining = targetTimestamp - Date.now();
    if (remaining <= 0) return;
    await sleep(Math.min(remaining, chunkMs), signal);
  }
}

/** Formatuje czas trwania w milisekundach jako "2h 14m" / "3m 20s". */
export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

/** Godzina zegarowa jako "HH:MM" z minut liczonych od polnocy. */
export function formatMinuteOfDay(minuteOfDay: number): string {
  const normalized = ((minuteOfDay % 1440) + 1440) % 1440;
  const h = Math.floor(normalized / 60);
  const m = normalized % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Parsuje "HH:MM" na minuty od polnocy. Rzuca przy zlym formacie. */
export function parseHHMM(value: string): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) throw new Error(`Nieprawidlowy format godziny: "${value}" (oczekiwano HH:MM)`);

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) throw new Error(`Godzina poza zakresem: "${value}"`);

  return hours * 60 + minutes;
}

/** Minuty od polnocy dla podanej daty (czas lokalny). */
export function minuteOfDay(date: Date): number {
  return date.getHours() * 60 + date.getMinutes();
}

/** Lokalna data jako YYYY-MM-DD, klucz do resetu limitow dobowych. */
export function localDayKey(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Czy `minute` mieszczy sie w oknie [start, end).
 * Obsluguje okna przechodzace przez polnoc (np. 23:00 - 07:00).
 */
export function isWithinWindow(minute: number, startMinute: number, endMinute: number): boolean {
  if (startMinute === endMinute) return false; // okno zerowej dlugosci
  if (startMinute < endMinute) return minute >= startMinute && minute < endMinute;
  return minute >= startMinute || minute < endMinute; // przez polnoc
}

/** Timestamp najblizszego wystapienia danej minuty doby (teraz lub w przyszlosci). */
export function nextOccurrenceOf(minuteTarget: number, from: Date = new Date()): number {
  const target = new Date(from);
  target.setHours(Math.floor(minuteTarget / 60), minuteTarget % 60, 0, 0);
  if (target.getTime() <= from.getTime()) target.setDate(target.getDate() + 1);
  return target.getTime();
}

/** Timestamp najblizszej polnocy, moment resetu limitu dobowego. */
export function nextMidnight(from: Date = new Date()): number {
  const midnight = new Date(from);
  midnight.setHours(24, 0, 0, 0);
  return midnight.getTime();
}

export class TimeoutError extends Error {}

/**
 * Nakladka czasowa na obietnice, ktorej nie da sie przerwac.
 *
 * Potrzebna tam, gdzie czekamy na cudzy kod bez wlasnego limitu - przede
 * wszystkim na Playwrighta przy zamykaniu przegladarki. Zaklinowany renderer
 * Chrome potrafi zawiesic `context.close()` na zawsze, a wtedy caly worker
 * stoi bez jednej linii w logu, czyli dokladnie w stanie, ktory z zewnatrz
 * wyglada na awarie.
 *
 * Przegrana obietnica leci dalej wlasnym torem (nie mamy jak jej anulowac),
 * wiec dostaje pusty `catch` - bez niego jej pozniejszy blad wywrocilby proces
 * przez `unhandledRejection`.
 */
export async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;

  const guard = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new TimeoutError(`${label}: przekroczono ${Math.round(ms / 1000)} s`)),
      ms,
    );
    timer.unref?.();
  });

  try {
    return await Promise.race([promise, guard]);
  } catch (err) {
    if (err instanceof TimeoutError) void promise.catch(() => undefined);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
