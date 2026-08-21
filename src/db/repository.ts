/**
 * Zapis historii odtwarzania i wymiana informacji z panelem.
 *
 * Dwie implementacje tego samego interfejsu:
 *   DbRecorder , pelny zapis do MySQL/MariaDB (gdy DB_ENABLED lub PANEL),
 *   NullRecorder, wersja pusta, gdy program dziala samodzielnie.
 * Dzieki temu orkiestrator nigdy nie sprawdza, czy baza jest wlaczona.
 *
 * ZASADA: zaden blad bazy nie moze zatrzymac odtwarzania. Wszystkie zapisy
 * sa best-effort i konczą sie wpisem w logu, nie wyjatkiem.
 */
import type { RowDataPacket, ResultSetHeader } from 'mysql2';
import type { Env } from '../config/env.js';
import type { ControlState, NowPlaying, SessionCounters, StatusSnapshot } from '../types.js';
import type { Logger } from '../util/logger.js';
import type { Notifier } from '../util/notifier.js';
import { NullNotifier } from '../util/notifier.js';
import { getPool, closePool } from './pool.js';

export interface Recorder {
  startSession(input: {
    playlistId: string;
    playlistName: string;
    deviceName: string;
    deviceKind: string;
  }): Promise<number | null>;

  /**
   * Zapisuje postep trwajacej sesji. Wolane w kolku, zeby panel pokazywal
   * przyrastajace minuty, a nagle ubicie procesu nie kasowalo calej sesji.
   */
  updateSession(sessionId: number | null, counters: SessionCounters): Promise<void>;

  endSession(
    sessionId: number | null,
    counters: SessionCounters,
    endReason: string,
  ): Promise<void>;

  /**
   * Zamyka sesje, ktore zostaly otwarte po poprzednim, ubitym procesie.
   * Zwraca liczbe domknietych wierszy.
   */
  closeDanglingSessions(): Promise<number>;

  recordTrack(
    sessionId: number | null,
    playlistId: string,
    track: NowPlaying,
    playedSeconds: number,
  ): Promise<void>;

  updateStatus(snapshot: StatusSnapshot): Promise<void>;
  logEvent(level: 'info' | 'warn' | 'error', kind: string, message: string): Promise<void>;
  readControl(): Promise<ControlState>;
  close(): Promise<void>;

  /**
   * Czy baza jest w tej chwili uznana za niedostepna.
   * Orkiestrator dopisuje to do stanu, zeby cisza w panelu miala wytlumaczenie.
   */
  readonly offline: boolean;
}

/** Wersja bez bazy, wszystko jest no-opem, sterowanie zawsze "run". */
export class NullRecorder implements Recorder {
  readonly offline = false;

  async startSession(): Promise<number | null> {
    return null;
  }
  async updateSession(): Promise<void> {}
  async endSession(): Promise<void> {}
  async closeDanglingSessions(): Promise<number> {
    return 0;
  }
  async recordTrack(): Promise<void> {}
  async updateStatus(): Promise<void> {}
  async logEvent(): Promise<void> {}
  async readControl(): Promise<ControlState> {
    return { mode: 'run', pausedUntil: null, reason: '', updatedBy: '' };
  }
  async close(): Promise<void> {}
}

/** Po ilu nieudanych zapytaniach z rzedu przestajemy probowac. */
const OUTAGE_AFTER_FAILURES = 2;

/** Jak dlugo trwa jedno okno milczenia, zanim sprobujemy bazy ponownie. */
const OUTAGE_WINDOW_MS = 60_000;

/**
 * To samo dla bledu, ktory sam sie nie naprawi.
 * Dobijanie sie co minute do kolumny, ktorej nie ma, niczego nie zmieni,
 * a zasypuje log i Discorda. Rzadsze proby wystarcza, zeby program wrocil
 * do zycia zaraz po tym, jak ktos uruchomi migracje.
 */
const SCHEMA_OUTAGE_WINDOW_MS = 5 * 60_000;

/** Jak czesto przypominac w logu, ze awaria bazy nadal trwa. */
const OUTAGE_NOTICE_MS = 5 * 60_000;

/**
 * Bledy, ktore nie sa awaria lacznosci i nie mina same.
 *
 * Rozroznienie jest tu wazne, bo prowadzi do zupelnie innego dzialania.
 * "Nie moge sie polaczyc" znaczy: czekaj, pewnie wroci. "Unknown column
 * health_state" znaczy: schemat jest starszy niz kod, uruchom migracje.
 * Wrzucone do jednego worka daja komunikat, ktory wysyla szukajacego
 * w zla strone - pod adres bazy, ktora przeciez odpowiada.
 */
const PERMANENT_DB_ERRORS: Record<string, string> = {
  ER_BAD_FIELD_ERROR: 'Schemat bazy jest starszy niz kod, brakuje kolumny. Uruchom:  npm run db:init',
  ER_NO_SUCH_TABLE: 'Brakuje tabeli. Uruchom:  npm run db:init',
  ER_BAD_DB_ERROR: 'Nie ma takiej bazy. Sprawdz DB_NAME w .env i uruchom:  npm run db:init',
  ER_ACCESS_DENIED_ERROR: 'Baza odrzucila dane logowania. Sprawdz DB_USER i DB_PASSWORD w .env.',
  ER_DBACCESS_DENIED_ERROR: 'Uzytkownik nie ma praw do tej bazy. Sprawdz uprawnienia DB_USER.',
  ER_PARSE_ERROR: 'Baza nie zrozumiala zapytania, prawdopodobnie za stara wersja serwera.',
};

/** Rada dla bledu, ktorego nie warto ponawiac; null dla zwyklej awarii lacznosci. */
function permanentProblem(err: unknown): string | null {
  const code = (err as { code?: string } | null)?.code;
  return (code && PERMANENT_DB_ERRORS[code]) ?? null;
}

export class DbRecorder implements Recorder {
  /** Do kiedy pomijamy zapytania, bo baza i tak nie odpowiada. */
  private outageUntil = 0;

  /** Nieudane zapytania z rzedu, podstawa decyzji o otwarciu bezpiecznika. */
  private failuresInRow = 0;

  /** Od kiedy trwa biezaca awaria; 0 znaczy, ze zadnej nie ma. */
  private outageSince = 0;

  /** Kiedy ostatnio powiedzielismy w logu, ze awaria trwa. */
  private lastNoticeAt = 0;

  /** Rada dla awarii, ktora nie minie sama; null przy zwyklym braku lacznosci. */
  private outageRemedy: string | null = null;

  constructor(
    private readonly env: Env,
    private readonly log: Logger,
    private readonly notifier: Notifier = new NullNotifier(),
  ) {}

  get offline(): boolean {
    return this.outageSince > 0;
  }

  /** Skad ta baza, jednym napisem - do logu i do powiadomienia. */
  private get address(): string {
    return `${this.env.DB_USER}@${this.env.DB_HOST}:${this.env.DB_PORT}/${this.env.DB_NAME}`;
  }

  /**
   * Wspolny wrapper: loguje blad i zwraca fallback zamiast rzucac.
   *
   * Dochodzi do tego bezpiecznik. Nieosiagalna baza kosztuje pelny limit
   * polaczenia PRZY KAZDYM zapytaniu, a zapytan jest kilkanascie na obieg
   * petli - bez tego worker zamieral na cale minuty i wygladal na powieszony.
   * Po dwoch nieudanych probach z rzedu przestajemy pukac na minute, oddajac
   * wartosci zastepcze od razu. Odtwarzanie w tym czasie idzie normalnie,
   * traci wylacznie panel i historia.
   */
  private async safe<T>(operation: string, task: () => Promise<T>, fallback: T): Promise<T> {
    if (Date.now() < this.outageUntil) {
      this.noticeOutage();
      return fallback;
    }

    try {
      const result = await task();
      this.recover();
      return result;
    } catch (err) {
      this.registerFailure(operation, err);
      return fallback;
    }
  }

  /** Baza odpowiedziala. Jesli wracamy z awarii, mowimy o tym glosno. */
  private recover(): void {
    this.failuresInRow = 0;
    this.outageUntil = 0;

    if (this.outageSince === 0) return;

    const downtime = Math.round((Date.now() - this.outageSince) / 1000);
    this.outageSince = 0;
    this.lastNoticeAt = 0;
    this.outageRemedy = null;
    this.log.info(`Baza danych znowu odpowiada (przerwa trwala ${downtime} s)`);
    this.notifier.notify({
      level: 'warn',
      kind: 'db_recovered',
      title: 'Baza danych znowu odpowiada',
      message: `Panel i statystyki dostaja komplet danych. Przerwa trwala ${downtime} s.`,
      fields: { Baza: this.address },
    });
  }

  /** Nieudane zapytanie: liczymy je i po serii otwieramy bezpiecznik. */
  private registerFailure(operation: string, err: unknown): void {
    this.failuresInRow += 1;
    const detail = err instanceof Error ? err.message : String(err);
    const remedy = permanentProblem(err);

    if (this.failuresInRow < OUTAGE_AFTER_FAILURES) {
      this.log.warn(`Baza danych: ${operation} nie powiodlo sie`, err);
      return;
    }

    const first = this.outageSince === 0;
    if (first) this.outageSince = Date.now();
    this.outageRemedy = remedy;
    this.outageUntil = Date.now() + (remedy ? SCHEMA_OUTAGE_WINDOW_MS : OUTAGE_WINDOW_MS);

    if (!first) {
      this.noticeOutage();
      return;
    }

    this.lastNoticeAt = Date.now();

    if (remedy) {
      // Baza ODPOWIADA, tylko nie rozumie zapytania. Mowienie tu "nie odpowiada"
      // kaze szukac zerwanej sieci zamiast uruchomic migracje.
      this.log.error(
        `Baza danych odrzuca zapytania (${this.address}), przy operacji "${operation}": ` +
          `${detail}. ${remedy}`,
      );
    } else {
      this.log.warn(
        `Baza danych nie odpowiada (${this.address}), przy operacji "${operation}": ${detail}. ` +
          `Odtwarzanie idzie dalej, zapytania wstrzymane na ${OUTAGE_WINDOW_MS / 1000} s.`,
      );
    }

    // Odtwarzanie leci dalej, ale panel od tej chwili pokazuje nieprawde:
    // status stoi w miejscu, a historia sesji nie przyrasta. To warto
    // zobaczyc na Discordzie, a nie odkryc po tygodniu w pustych statystykach.
    this.notifier.notify({
      level: remedy ? 'error' : 'warn',
      kind: remedy ? 'db_schema' : 'db_error',
      title: remedy ? 'Baza danych odrzuca zapytania' : 'Baza danych nie odpowiada',
      message:
        `Operacja "${operation}" nie powiodla sie. Odtwarzanie dziala dalej, ale panel ` +
        'i statystyki nie dostaja nowych danych.' +
        (remedy ? `\n\n${remedy}` : ''),
      fields: { Baza: this.address, Blad: detail.slice(0, 900) },
    });
  }

  /** Przypomnienie w logu, ze awaria trwa - rzadkie, zeby nie zasypac pliku. */
  private noticeOutage(): void {
    const now = Date.now();
    if (now - this.lastNoticeAt < OUTAGE_NOTICE_MS) return;

    this.lastNoticeAt = now;
    const minutes = Math.round((now - this.outageSince) / 60_000);

    if (this.outageRemedy) {
      this.log.error(
        `Baza danych odrzuca zapytania od ${minutes} min (${this.address}). ` +
          `Samo nie przejdzie. ${this.outageRemedy}`,
      );
      return;
    }

    this.log.warn(
      `Baza danych milczy od ${minutes} min (${this.address}). Program gra dalej, ` +
        'panel i statystyki czekaja na jej powrot.',
    );
  }

  async startSession(input: {
    playlistId: string;
    playlistName: string;
    deviceName: string;
    deviceKind: string;
  }): Promise<number | null> {
    return this.safe(
      'zapis rozpoczecia sesji',
      async () => {
        const [result] = await getPool(this.env).execute<ResultSetHeader>(
          `INSERT INTO listening_sessions
             (playlist_id, playlist_name, device_name, device_kind, started_at)
           VALUES (?, ?, ?, ?, NOW())`,
          [input.playlistId, input.playlistName, input.deviceName, input.deviceKind],
        );
        return result.insertId;
      },
      null,
    );
  }

  async updateSession(sessionId: number | null, counters: SessionCounters): Promise<void> {
    if (sessionId === null) return;

    // celowo bez ended_at i end_reason: sesja nadal trwa, a te dwie kolumny
    // odrozniaja sesje domknieta od przerwanej w polowie
    await this.safe(
      'zapis postepu sesji',
      async () => {
        await getPool(this.env).execute(
          `UPDATE listening_sessions
              SET played_seconds = ?, skips = ?, seeks = ?, micro_pauses = ?, recoveries = ?
            WHERE id = ?`,
          [
            Math.round(counters.playedSeconds),
            counters.skips,
            counters.seeks,
            counters.microPauses,
            counters.recoveries,
            sessionId,
          ],
        );
      },
      undefined,
    );
  }

  /**
   * Sesja bez ended_at pochodzi z procesu, ktory nie zdazyl sie pozegnac
   * (ubicie, restart maszyny, wyjatek). Minuty ma juz zapisane dzieki
   * updateSession, brakuje jej tylko domkniecia.
   */
  async closeDanglingSessions(): Promise<number> {
    return this.safe(
      'domkniecie porzuconych sesji',
      async () => {
        const [result] = await getPool(this.env).execute<ResultSetHeader>(
          `UPDATE listening_sessions
              SET ended_at = COALESCE(ended_at, DATE_ADD(started_at, INTERVAL played_seconds SECOND)),
                  end_reason = 'aborted'
            WHERE ended_at IS NULL`,
        );
        return result.affectedRows;
      },
      0,
    );
  }

  async endSession(
    sessionId: number | null,
    counters: SessionCounters,
    endReason: string,
  ): Promise<void> {
    if (sessionId === null) return;

    await this.safe(
      'zapis zakonczenia sesji',
      async () => {
        await getPool(this.env).execute(
          `UPDATE listening_sessions
              SET ended_at = NOW(), played_seconds = ?, skips = ?, seeks = ?,
                  micro_pauses = ?, recoveries = ?, end_reason = ?
            WHERE id = ?`,
          [
            Math.round(counters.playedSeconds),
            counters.skips,
            counters.seeks,
            counters.microPauses,
            counters.recoveries,
            endReason,
            sessionId,
          ],
        );
      },
      undefined,
    );
  }

  async recordTrack(
    sessionId: number | null,
    playlistId: string,
    track: NowPlaying,
    playedSeconds: number,
  ): Promise<void> {
    await this.safe(
      'zapis utworu',
      async () => {
        await getPool(this.env).execute(
          `INSERT INTO track_plays (session_id, playlist_id, title, artist, started_at, played_seconds)
           VALUES (?, ?, ?, ?, NOW(), ?)`,
          [sessionId, playlistId, track.title.slice(0, 255), track.artist.slice(0, 255), Math.round(playedSeconds)],
        );
      },
      undefined,
    );
  }

  async updateStatus(snapshot: StatusSnapshot): Promise<void> {
    await this.safe(
      'aktualizacja statusu',
      async () => {
        await getPool(this.env).execute(
          `UPDATE worker_status
              SET state = ?, detail = ?, playlist_name = ?, device_name = ?,
                  track_title = ?, track_artist = ?, phase_ends_at = ?,
                  listened_today_minutes = ?, daily_limit_minutes = ?,
                  sessions_today = ?, pid = ?,
                  health_state = ?, health_detail = ?, health_checked_at = ?,
                  updated_at = NOW()
            WHERE id = 1`,
          [
            snapshot.state,
            snapshot.detail.slice(0, 255),
            snapshot.playlistName.slice(0, 190),
            snapshot.deviceName.slice(0, 120),
            snapshot.trackTitle.slice(0, 255),
            snapshot.trackArtist.slice(0, 255),
            snapshot.phaseEndsAt,
            Math.round(snapshot.listenedTodayMinutes),
            snapshot.dailyLimitMinutes,
            snapshot.sessionsToday,
            process.pid,
            snapshot.healthState.slice(0, 16),
            snapshot.healthDetail.slice(0, 255),
            snapshot.healthCheckedAt,
          ],
        );
      },
      undefined,
    );
  }

  async logEvent(level: 'info' | 'warn' | 'error', kind: string, message: string): Promise<void> {
    await this.safe(
      'zapis zdarzenia',
      async () => {
        await getPool(this.env).execute(
          `INSERT INTO events (level, kind, message) VALUES (?, ?, ?)`,
          [level, kind.slice(0, 48), message.slice(0, 500)],
        );
      },
      undefined,
    );
  }

  async readControl(): Promise<ControlState> {
    const fallback: ControlState = { mode: 'run', pausedUntil: null, reason: '', updatedBy: '' };

    return this.safe(
      'odczyt sterowania',
      async () => {
        const [rows] = await getPool(this.env).execute<RowDataPacket[]>(
          `SELECT mode, paused_until, reason, updated_by FROM control WHERE id = 1`,
        );
        const row = rows[0];
        if (!row) return fallback;

        return {
          mode: row.mode === 'pause' ? 'pause' : 'run',
          pausedUntil: row.paused_until ? new Date(row.paused_until as string) : null,
          reason: String(row.reason ?? ''),
          updatedBy: String(row.updated_by ?? ''),
        } satisfies ControlState;
      },
      // przy awarii bazy program gra dalej, brak lacznosci z panelem
      // nie jest powodem do zatrzymania odtwarzania
      fallback,
    );
  }

  async close(): Promise<void> {
    await closePool();
  }
}

/** Wybiera implementacje na podstawie konfiguracji. */
export function createRecorder(env: Env, log: Logger, notifier?: Notifier): Recorder {
  const dbNeeded = env.DB_ENABLED || env.PANEL;
  return dbNeeded ? new DbRecorder(env, log.child('db'), notifier) : new NullRecorder();
}
