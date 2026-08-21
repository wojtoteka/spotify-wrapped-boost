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
}

/** Wersja bez bazy, wszystko jest no-opem, sterowanie zawsze "run". */
export class NullRecorder implements Recorder {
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

export class DbRecorder implements Recorder {
  constructor(
    private readonly env: Env,
    private readonly log: Logger,
    private readonly notifier: Notifier = new NullNotifier(),
  ) {}

  /** Wspolny wrapper: loguje blad i zwraca fallback zamiast rzucac. */
  private async safe<T>(operation: string, task: () => Promise<T>, fallback: T): Promise<T> {
    try {
      return await task();
    } catch (err) {
      this.log.warn(`Baza danych: ${operation} nie powiodlo sie`, err);

      // Odtwarzanie leci dalej, ale panel od tej chwili pokazuje nieprawde:
      // status stoi w miejscu, a historia sesji nie przyrasta. To warto
      // zobaczyc na Discordzie, a nie odkryc po tygodniu w pustych statystykach.
      this.notifier.notify({
        level: 'warn',
        kind: 'db_error',
        title: 'Baza danych nie odpowiada',
        message:
          `Operacja "${operation}" nie powiodla sie. Odtwarzanie dziala dalej, ale panel ` +
          'i statystyki nie dostaja nowych danych.',
        fields: {
          Baza: `${this.env.DB_USER}@${this.env.DB_HOST}:${this.env.DB_PORT}/${this.env.DB_NAME}`,
          Blad: err instanceof Error ? err.message.slice(0, 900) : String(err).slice(0, 900),
        },
      });
      return fallback;
    }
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
