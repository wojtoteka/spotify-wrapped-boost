/**
 * Sygnalizowanie, ze dluga operacja nadal trwa.
 *
 * Program z natury spedza wiekszosc czasu na czekaniu: na render web playera,
 * na licencje Widevine, na przerwe miedzy sesjami. Kod byl przy tym calkowicie
 * niemy, wiec kazde dluzsze czekanie z zewnatrz wygladalo identycznie jak
 * zawieszenie - a najczesciej niczym zlym nie bylo.
 *
 * Ten modul zamienia cisze w rytm. Operacja opakowana w `withProgress`
 * co jakis czas melduje, ile juz trwa, a po przekroczeniu progu podnosi ton
 * na ostrzezenie, ciagle jednak mowiac wprost: to trwa dluzej niz zwykle,
 * ale program pracuje.
 *
 * Zasada, ktora ksztaltuje ten kod: krotkie operacje musza zostac ciche.
 * Linia o zakonczeniu pojawia sie wylacznie wtedy, gdy wczesniej padla
 * chociaz jedna linia o trwaniu, inaczej log zarosl by meldunkami
 * o czynnosciach zalatwionych w dwie sekundy.
 */
import type { Logger } from './logger.js';
import { formatDuration } from './time.js';

export interface ProgressOptions {
  /** Co ile ms przypominac, ze operacja jeszcze trwa. */
  tickMs?: number;
  /** Po jakim czasie przypomnienie zmienia ton z info na ostrzezenie. */
  warnAfterMs?: number;
  /** Czy zapowiedziec start osobna linia (gdy wywolujacy nie zrobil tego sam). */
  announceStart?: boolean;
}

const DEFAULT_TICK_MS = 15_000;
const DEFAULT_WARN_AFTER_MS = 60_000;

/**
 * Uruchamia zadanie, meldujac w logu, ze wciaz sie wykonuje.
 * Zwraca dokladnie to, co zadanie, i nie tlumi zadnego bledu.
 */
export async function withProgress<T>(
  log: Logger,
  label: string,
  task: () => Promise<T>,
  options: ProgressOptions = {},
): Promise<T> {
  const tickMs = options.tickMs ?? DEFAULT_TICK_MS;
  const warnAfterMs = options.warnAfterMs ?? DEFAULT_WARN_AFTER_MS;

  const startedAt = Date.now();
  let ticked = false;

  if (options.announceStart) log.info(`${label}...`);

  const timer = setInterval(() => {
    ticked = true;
    const elapsed = Date.now() - startedAt;
    const line = `${label}: nadal trwa (${formatDuration(elapsed)}), program pracuje`;

    if (elapsed >= warnAfterMs) {
      log.warn(`${line}, to dluzej niz zwykle`);
    } else {
      log.info(line);
    }
  }, tickMs);
  timer.unref?.();

  try {
    const result = await task();
    // o zakonczeniu mowimy tylko wtedy, gdy wczesniej bylo o co pytac
    if (ticked) log.info(`${label}: gotowe po ${formatDuration(Date.now() - startedAt)}`);
    return result;
  } catch (err) {
    if (ticked) {
      log.warn(`${label}: przerwane bledem po ${formatDuration(Date.now() - startedAt)}`);
    }
    throw err;
  } finally {
    clearInterval(timer);
  }
}

/**
 * Zegar do dlugiego czekania pocietego na kawalki.
 *
 * Odpowiada na jedno pytanie: czy wypada juz cos powiedziec. Trzyma wlasny
 * znacznik ostatniego meldunku, dzieki czemu wywolujacy nie musi zylowac
 * arytmetyki w petli, a odstepy sa rowne niezaleznie od tego, jak czesto
 * petla sie kreci.
 */
export class ProgressTicker {
  private lastReportAt = Date.now();

  constructor(private readonly everyMs: number) {}

  /** Czy minelo tyle czasu, ze warto zameldowac postep. */
  due(now: number = Date.now()): boolean {
    if (now - this.lastReportAt < this.everyMs) return false;
    this.lastReportAt = now;
    return true;
  }

  /** Przesuwa termin nastepnego meldunku, bez zglaszania gotowosci. */
  reset(now: number = Date.now()): void {
    this.lastReportAt = now;
  }
}
