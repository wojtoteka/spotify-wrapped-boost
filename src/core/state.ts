/**
 * Trwaly stan programu (data/state.json).
 *
 * Po co: limit dobowy i blokada powtorzen musza przezyc restart procesu.
 * Bez tego wystarczyloby zrestartowac program, zeby wyzerowac licznik minut
 * i wygenerowac 24 h ciaglego odtwarzania, czyli dokladnie to, czego
 * ten program ma unikac.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import type { AppState } from '../types.js';
import type { Logger } from '../util/logger.js';
import { localDayKey } from '../util/time.js';

function emptyState(): AppState {
  return {
    day: localDayKey(),
    listenedMinutesToday: 0,
    sessionsToday: 0,
    sessionsTotal: 0,
    recentPlaylistIds: [],
    quietStartMinute: null,
    quietEndMinute: null,
    activeStartMinute: null,
    activeEndMinute: null,
    updatedAt: new Date().toISOString(),
  };
}

/** Odsiewa uszkodzony lub niepelny plik stanu, uzupelniajac brakujace pola. */
function sanitize(raw: unknown): AppState {
  const fallback = emptyState();
  if (typeof raw !== 'object' || raw === null) return fallback;

  const candidate = raw as Partial<AppState>;
  const isFiniteNumber = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0;

  return {
    day: typeof candidate.day === 'string' ? candidate.day : fallback.day,
    listenedMinutesToday: isFiniteNumber(candidate.listenedMinutesToday)
      ? candidate.listenedMinutesToday
      : 0,
    sessionsToday: isFiniteNumber(candidate.sessionsToday) ? candidate.sessionsToday : 0,
    sessionsTotal: isFiniteNumber(candidate.sessionsTotal) ? candidate.sessionsTotal : 0,
    recentPlaylistIds: Array.isArray(candidate.recentPlaylistIds)
      ? candidate.recentPlaylistIds.filter((id): id is string => typeof id === 'string').slice(0, 20)
      : [],
    quietStartMinute: isFiniteNumber(candidate.quietStartMinute) ? candidate.quietStartMinute : null,
    quietEndMinute: isFiniteNumber(candidate.quietEndMinute) ? candidate.quietEndMinute : null,
    activeStartMinute: isFiniteNumber(candidate.activeStartMinute) ? candidate.activeStartMinute : null,
    activeEndMinute: isFiniteNumber(candidate.activeEndMinute) ? candidate.activeEndMinute : null,
    updatedAt: typeof candidate.updatedAt === 'string' ? candidate.updatedAt : fallback.updatedAt,
  };
}

export class StateStore {
  private state: AppState;

  private constructor(
    private readonly filePath: string,
    initial: AppState,
    private readonly log: Logger,
  ) {
    this.state = initial;
  }

  /** Wczytuje stan z dysku; uszkodzony plik nie blokuje startu. */
  static load(dataDir: string, log: Logger): StateStore {
    const filePath = resolvePath(dataDir, 'state.json');
    mkdirSync(dirname(filePath), { recursive: true });

    try {
      const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
      const state = sanitize(parsed);
      log.debug(`Wczytano stan z ${filePath}`);
      return new StateStore(filePath, state, log);
    } catch {
      log.info('Brak zapisanego stanu, startuje od zera');
      return new StateStore(filePath, emptyState(), log);
    }
  }

  get current(): Readonly<AppState> {
    return this.state;
  }

  /**
   * Zapis atomowy: najpierw plik tymczasowy, potem podmiana nazwy.
   * Ubicie procesu w trakcie zapisu nie zostawi wtedy obcietego JSON-a.
   */
  private persist(): void {
    this.state.updatedAt = new Date().toISOString();
    const tempPath = `${this.filePath}.tmp`;

    try {
      writeFileSync(tempPath, JSON.stringify(this.state, null, 2), 'utf8');
      renameSync(tempPath, this.filePath);
    } catch (err) {
      this.log.warn('Nie udalo sie zapisac stanu na dysk', err);
    }
  }

  /**
   * Resetuje liczniki dobowe po zmianie dnia.
   * Zwraca true, gdy doszlo do przelaczenia doby.
   */
  rollDay(): boolean {
    const today = localDayKey();
    if (this.state.day === today) return false;

    this.log.info(
      `Nowa doba (${today}), zeruje licznik. Wczoraj: ` +
        `${Math.round(this.state.listenedMinutesToday)} min w ${this.state.sessionsToday} sesjach.`,
    );

    this.state.day = today;
    this.state.listenedMinutesToday = 0;
    this.state.sessionsToday = 0;
    // granice godzin ciszy i godzin pracy losowane sa na nowo kazdego dnia
    this.state.quietStartMinute = null;
    this.state.quietEndMinute = null;
    this.state.activeStartMinute = null;
    this.state.activeEndMinute = null;
    this.persist();
    return true;
  }

  /** Dopisuje faktycznie odsluchane minuty do licznika dobowego. */
  addListenedMinutes(minutes: number): void {
    if (minutes <= 0) return;
    this.state.listenedMinutesToday += minutes;
    this.persist();
  }

  /** Rejestruje rozpoczecie sesji na danej playliscie. */
  registerSession(playlistId: string): void {
    this.state.sessionsToday += 1;
    this.state.sessionsTotal += 1;
    this.state.recentPlaylistIds = [playlistId, ...this.state.recentPlaylistIds].slice(0, 20);
    this.persist();
  }

  /**
   * Cofa rejestracje sesji, ktora skonczyla sie, zanim cokolwiek zagrala.
   *
   * Sesja przerwana w pierwszej minucie przez przejecie konta nie jest
   * sluchaniem i nie ma prawa liczyc sie do rytmu doby. Bez tego cofniecia
   * kilka takich konfliktow pod rzad dobijalo licznik do LONG_BREAK_EVERY_SESSIONS
   * i program szedl na przerwe dluga (nawet trzygodzinna) za sesje, ktora
   * nie zagrala ani jednego utworu.
   *
   * Playlista wypada tez z blokady powtorzen - skoro jej nie uslyszelismy,
   * nie ma powodu odkladac jej na pozniej.
   */
  rollbackSession(playlistId: string): void {
    this.state.sessionsToday = Math.max(0, this.state.sessionsToday - 1);
    this.state.sessionsTotal = Math.max(0, this.state.sessionsTotal - 1);

    if (this.state.recentPlaylistIds[0] === playlistId) {
      this.state.recentPlaylistIds = this.state.recentPlaylistIds.slice(1);
    }
    this.persist();
  }

  /** Zapisuje wylosowane na dzis granice godzin ciszy. */
  setQuietWindow(startMinute: number, endMinute: number): void {
    this.state.quietStartMinute = startMinute;
    this.state.quietEndMinute = endMinute;
    this.persist();
  }

  /** Zapisuje wylosowane na dzis granice godzin pracy. */
  setActiveWindow(startMinute: number, endMinute: number): void {
    this.state.activeStartMinute = startMinute;
    this.state.activeEndMinute = endMinute;
    this.persist();
  }

  /** Ile minut zostalo do wyczerpania limitu dobowego. */
  remainingMinutes(dailyLimit: number): number {
    return Math.max(0, dailyLimit - this.state.listenedMinutesToday);
  }
}
