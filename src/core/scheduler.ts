/**
 * Harmonogram doby: godziny ciszy, limit dobowy i dobor przerw.
 *
 * Sedno realizmu siedzi w losowosci granic. Gdyby program codziennie milkl
 * o 01:30 i budzil sie o 08:20 co do minuty, wzorzec bylby widoczny golym okiem
 * w kazdym raporcie. Dlatego granice sa co dnia przesuwane o losowa wartosc
 * i utrwalane w stanie — zeby restart procesu w srodku nocy nie wylosowal
 * ich po raz drugi i nie obudzil programu za wczesnie.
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
  const wrap = (minute: number): number => ((minute % 1440) + 1440) % 1440;

  const startMinute = wrap(env.quietStartMinute + randomInt(-jitter, jitter));
  const endMinute = wrap(env.quietEndMinute + randomInt(-jitter, jitter));

  state.setQuietWindow(startMinute, endMinute);
  return { startMinute, endMinute };
}

/** Czy jestesmy teraz w oknie ciszy. */
export function isQuietNow(window: QuietWindow, now: Date = new Date()): boolean {
  return isWithinWindow(minuteOfDay(now), window.startMinute, window.endMinute);
}

/** Moment zakonczenia ciszy jako timestamp. */
export function quietEndsAt(window: QuietWindow, now: Date = new Date()): number {
  return nextOccurrenceOf(window.endMinute, now);
}

/** Opis okna ciszy do logu i panelu. */
export function describeQuietWindow(window: QuietWindow): string {
  return `${formatMinuteOfDay(window.startMinute)}-${formatMinuteOfDay(window.endMinute)}`;
}

export interface BreakPlan {
  minutes: number;
  isLong: boolean;
}

/**
 * Dobiera dlugosc przerwy po sesji.
 * Co LONG_BREAK_EVERY_SESSIONS sesji wypada przerwa dluga — to odpowiednik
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
 * Zwraca 0, gdy nie ma juz sensu zaczynac (mniej niz 5 minut budzetu) —
 * krotsze odtworzenia i tak nie licza sie w statystykach Spotify.
 */
export function clampSessionToBudget(sessionMinutes: number, remainingMinutes: number): number {
  if (remainingMinutes < 5) return 0;
  return Math.min(sessionMinutes, Math.floor(remainingMinutes));
}

/** Czas w ms do konca podanej liczby minut — skrot dla czytelnosci wywolan. */
export function minutesToMs(minutes: number): number {
  return minutes * MINUTE;
}
