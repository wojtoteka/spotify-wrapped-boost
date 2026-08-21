/**
 * Harmonogram doby: godziny ciszy, godziny pracy, limit dobowy i dobor przerw.
 *
 * Sedno realizmu siedzi w losowosci granic. Gdyby program codziennie milkl
 * o 01:30 i budzil sie o 08:20 co do minuty, wzorzec bylby widoczny golym okiem
 * w kazdym raporcie. Dlatego granice sa co dnia przesuwane o losowa wartosc
 * i utrwalane w stanie, zeby restart procesu w srodku nocy nie wylosowal
 * ich po raz drugi i nie obudzil programu za wczesnie.
 *
 * Dwa okna, dwa przeciwne znaczenia:
 *   * godziny ciszy  , program NIE gra w tym oknie (domyslny tryb calodobowy),
 *   * godziny pracy  , program gra WYLACZNIE w tym oknie (ACTIVE_HOURS_ENABLED).
 * Wlaczenie godzin pracy zastepuje godziny ciszy, bo dwa sprzeczne rozklady
 * doby jednoczesnie daja tylko trudne do przewidzenia dziury w harmonogramie.
 */
import type { Env } from '../config/env.js';
import type { StateStore } from './state.js';
import { randomInt } from '../util/random.js';
import { gaussianInt } from '../util/random.js';
import {
  MINUTE,
  formatMinuteOfDay,
  isWithinWindow,
  minuteOfDay,
  nextOccurrenceOf,
} from '../util/time.js';

export interface QuietWindow {
  startMinute: number;
  endMinute: number;
}

/** Okno godzin pracy, ta sama para minut co wyzej, tylko o odwrotnym sensie. */
export type ActiveWindow = QuietWindow;

/** Sprowadza dowolna liczbe minut do zakresu doby [0, 1440). */
function wrapMinute(minute: number): number {
  return ((minute % 1440) + 1440) % 1440;
}

/**
 * Zwraca okno ciszy obowiazujace dzisiaj.
 * Jesli nie zostalo jeszcze wylosowane, robi to teraz i zapisuje w stanie.
 */
export function resolveQuietWindow(env: Env, state: StateStore): QuietWindow {
  const stored = state.current;
  if (stored.quietStartMinute !== null && stored.quietEndMinute !== null) {
    return { startMinute: stored.quietStartMinute, endMinute: stored.quietEndMinute };
  }

  const jitter = env.QUIET_HOURS_JITTER_MINUTES;

  const startMinute = wrapMinute(env.quietStartMinute + randomInt(-jitter, jitter));
  const endMinute = wrapMinute(env.quietEndMinute + randomInt(-jitter, jitter));

  state.setQuietWindow(startMinute, endMinute);
  return { startMinute, endMinute };
}

/**
 * Zwraca okno godzin pracy obowiazujace dzisiaj.
 * Dziala tak samo jak `resolveQuietWindow`: raz wylosowane granice siedza
 * w stanie do konca doby, wiec restart procesu nie przesuwa ich po raz drugi.
 */
export function resolveActiveWindow(env: Env, state: StateStore): ActiveWindow {
  const stored = state.current;
  if (stored.activeStartMinute !== null && stored.activeEndMinute !== null) {
    return { startMinute: stored.activeStartMinute, endMinute: stored.activeEndMinute };
  }

  const jitter = env.ACTIVE_HOURS_JITTER_MINUTES;

  const startMinute = wrapMinute(env.activeStartMinute + randomInt(-jitter, jitter));
  let endMinute = wrapMinute(env.activeEndMinute + randomInt(-jitter, jitter));

  // losowanie moglo zetknac granice; okno zerowej dlugosci znaczy "nigdy nie graj",
  // a to nie jest to, o co prosil ktokolwiek ustawiajac godziny pracy
  if (endMinute === startMinute) endMinute = wrapMinute(endMinute + 1);

  state.setActiveWindow(startMinute, endMinute);
  return { startMinute, endMinute };
}

/** Czy jestesmy teraz w oknie godzin pracy. */
export function isActiveNow(window: ActiveWindow, now: Date = new Date()): boolean {
  return isWithinWindow(minuteOfDay(now), window.startMinute, window.endMinute);
}

/** Moment otwarcia okna pracy jako timestamp. */
export function activeStartsAt(window: ActiveWindow, now: Date = new Date()): number {
  return nextOccurrenceOf(window.startMinute, now);
}

/** Moment zamkniecia okna pracy jako timestamp. */
export function activeEndsAt(window: ActiveWindow, now: Date = new Date()): number {
  return nextOccurrenceOf(window.endMinute, now);
}

/**
 * Ile pelnych minut zostalo do zamkniecia okna pracy.
 *
 * Poza oknem zwraca 0, a nie czas do jego konca. To celowe: miedzy bramka
 * godzin pracy a startem sesji potrafi minac sporo czasu (samo zalogowanie
 * z kodem z e-maila to nawet kilkanascie minut), wiec funkcja musi sama
 * pilnowac, ze nie da budzetu na sesje zaczynana juz po godzinach.
 */
export function minutesLeftInWindow(window: ActiveWindow, now: Date = new Date()): number {
  if (!isActiveNow(window, now)) return 0;
  return Math.max(0, Math.floor((activeEndsAt(window, now) - now.getTime()) / MINUTE));
}

/** Czy jestesmy teraz w oknie ciszy. */
export function isQuietNow(window: QuietWindow, now: Date = new Date()): boolean {
  return isWithinWindow(minuteOfDay(now), window.startMinute, window.endMinute);
}

/** Moment zakonczenia ciszy jako timestamp. */
export function quietEndsAt(window: QuietWindow, now: Date = new Date()): number {
  return nextOccurrenceOf(window.endMinute, now);
}

/** Opis okna (ciszy albo pracy) do logu i panelu. */
export function describeWindow(window: QuietWindow): string {
  return `${formatMinuteOfDay(window.startMinute)}-${formatMinuteOfDay(window.endMinute)}`;
}

export interface BreakPlan {
  minutes: number;
  isLong: boolean;
}

/**
 * Dobiera dlugosc przerwy po sesji.
 * Co LONG_BREAK_EVERY_SESSIONS sesji wypada przerwa dluga, to odpowiednik
 * wyjscia z domu albo przerwy na obiad. Bez niej doba skladalaby sie
 * z rownych klockow po kilkadziesiat minut, co jest wzorcem maszyny.
 */
export function planBreak(env: Env, sessionsToday: number): BreakPlan {
  const longEvery = env.LONG_BREAK_EVERY_SESSIONS;
  const isLong = longEvery > 0 && sessionsToday > 0 && sessionsToday % longEvery === 0;

  const minutes = isLong
    ? gaussianInt(env.LONG_BREAK_MIN_MINUTES, env.LONG_BREAK_MAX_MINUTES)
    : gaussianInt(env.BREAK_MIN_MINUTES, env.BREAK_MAX_MINUTES);

  return { minutes: Math.max(1, minutes), isLong };
}

/**
 * Przycina dlugosc sesji do limitu dobowego.
 * Zwraca 0, gdy nie ma juz sensu zaczynac (mniej niz 5 minut budzetu) -
 * krotsze odtworzenia i tak nie licza sie w statystykach Spotify.
 */
export function clampSessionToBudget(sessionMinutes: number, remainingMinutes: number): number {
  if (remainingMinutes < 5) return 0;
  return Math.min(sessionMinutes, Math.floor(remainingMinutes));
}

/** Czas w ms do konca podanej liczby minut, skrot dla czytelnosci wywolan. */
export function minutesToMs(minutes: number): number {
  return minutes * MINUTE;
}
