/**
 * Wspolne typy domenowe projektu.
 */

/** Playlista tak, jak zapisuje ja uzytkownik w music.json. */
export interface RawPlaylist {
  name: string;
  url: string;
  /** Procentowa szansa wylosowania. Nie musi sumowac sie do 100. */
  chance: number;
  enabled: boolean;
  /** Nadpisanie globalnej minimalnej dlugosci sesji dla tej playlisty. */
  minMinutes?: number;
  /** Nadpisanie globalnej maksymalnej dlugosci sesji dla tej playlisty. */
  maxMinutes?: number;
}

/** Playlista po walidacji i normalizacji wag. */
export interface Playlist extends RawPlaylist {
  /** Identyfikator wyciagniety z URL-a, np. "37i9dQZEVXbN6itCcaL3Tt". */
  id: string;
  /** Kanoniczny URL bez parametrow sledzacych (?si=...). */
  url: string;
  /** Znormalizowana waga w zakresie 0-1, suma po wszystkich aktywnych = 1. */
  weight: number;
  /** Realny udzial procentowy po normalizacji, do wyswietlania. */
  effectiveChance: number;
}

/** Stan utrwalany miedzy restartami procesu. */
export interface AppState {
  /** Dzien lokalny w formacie YYYY-MM-DD, do resetu limitu dobowego. */
  day: string;
  /** Ile minut faktycznego odtwarzania zaliczono dzisiaj. */
  listenedMinutesToday: number;
  /** Liczba sesji rozpoczetych dzisiaj. */
  sessionsToday: number;
  /** Licznik sesji od poczatku istnienia instalacji. */
  sessionsTotal: number;
  /** Id ostatnio granych playlist, od najnowszej. Blokada powtorzen. */
  recentPlaylistIds: string[];
  /** Wylosowane na dzis granice godzin ciszy (minuty od polnocy). */
  quietStartMinute: number | null;
  quietEndMinute: number | null;
  /** Wylosowane na dzis granice godzin pracy (minuty od polnocy). */
  activeStartMinute: number | null;
  activeEndMinute: number | null;
  /** ISO timestamp ostatniego zapisu, czysto informacyjnie. */
  updatedAt: string;
}

/** Podsumowanie jednej sesji sluchania. */
export interface SessionResult {
  playlistId: string;
  playlistName: string;
  startedAt: Date;
  endedAt: Date;
  /** Minuty faktycznego odtwarzania (bez mikro-pauz). */
  playedMinutes: number;
  /** Ile razy trzeba bylo ratowac odtwarzanie. */
  recoveries: number;
  /** Ile utworow przewinieto. */
  skips: number;
  /** Ile mikro-przerw zrobiono. */
  microPauses: number;
  /** Powod zakonczenia sesji. */
  reason: 'completed' | 'aborted' | 'error';
}

/** Aktualnie grany utwor odczytany z interfejsu web playera. */
export interface NowPlaying {
  title: string;
  artist: string;
}

/** Faza, w ktorej znajduje sie worker, pokazywana w panelu. */
export type WorkerState =
  | 'starting'
  /**
   * Wszystko miedzy decyzja "gramy" a pierwsza nuta: start przegladarki,
   * logowanie, otwieranie playlisty, rozruch odtwarzania. Bez wlasnej fazy
   * panel zostawal w tym czasie przy opisie POPRZEDNIEJ fazy z wygaslym
   * odliczaniem, czyli pokazywal "Przerwa, lada moment" przez cala minute
   * poprawnej pracy - i wygladalo to na zawieszenie.
   */
  | 'preparing'
  | 'playing'
  | 'break'
  | 'quiet_hours'
  | 'outside_hours'
  | 'daily_limit'
  | 'paused_manual'
  | 'yielding_device'
  | 'error'
  | 'stopped';

/** Migawka stanu workera zapisywana do bazy (heartbeat dla panelu). */
export interface StatusSnapshot {
  state: WorkerState;
  detail: string;
  playlistName: string;
  deviceName: string;
  trackTitle: string;
  trackArtist: string;
  /** Kiedy konczy sie biezaca faza (sesja, przerwa, cisza nocna). */
  phaseEndsAt: Date | null;
  listenedTodayMinutes: number;
  dailyLimitMinutes: number;
  sessionsToday: number;
  /**
   * Werdykt kontroli przez Web API Spotify ('ok' | 'warn' | 'bad' |
   * 'unknown' | 'off'). Odpowiada na inne pytanie niz `state`: tamten mowi,
   * co program ROBI, ten - czy Spotify to potwierdza.
   */
  healthState: string;
  healthDetail: string;
  /** Kiedy odbyla sie ostatnia kontrola; `null`, gdy zadnej jeszcze nie bylo. */
  healthCheckedAt: Date | null;
}

/** Polecenie sterujace ustawione z panelu. */
export interface ControlState {
  mode: 'run' | 'pause';
  /** Do kiedy obowiazuje pauza; `null` przy pauzie bezterminowej. */
  pausedUntil: Date | null;
  reason: string;
  updatedBy: string;
}

/** Statystyki zebrane w trakcie jednej sesji. */
export interface SessionCounters {
  playedSeconds: number;
  skips: number;
  seeks: number;
  microPauses: number;
  recoveries: number;
}
