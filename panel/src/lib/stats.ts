/**
 * Zapytania statystyczne panelu.
 *
 * Wszystkie liczby biora sie z dwoch tabel zapisywanych przez workera:
 * `listening_sessions` (ile i czego sluchano) oraz `track_plays` (konkretne
 * utwory). Zakres dni jest wszedzie parametrem, zeby ten sam kod obsluzyl
 * podglad tygodnia, miesiaca i calej historii.
 */
import 'server-only';
import type { RowDataPacket } from 'mysql2';
import { query, queryOne } from './db';

/** `null` w zakresie oznacza "cala historia". */
export type DayRange = number | null;

/** Fragment WHERE ograniczajacy do ostatnich N dni. */
function sinceClause(column: string, days: DayRange): { sql: string; params: number[] } {
  if (days === null) return { sql: '', params: [] };
  return { sql: ` AND ${column} >= DATE_SUB(NOW(), INTERVAL ? DAY)`, params: [days] };
}

export interface WorkerStatus {
  state: string;
  detail: string;
  playlistName: string;
  deviceName: string;
  trackTitle: string;
  trackArtist: string;
  phaseEndsAt: string | null;
  listenedTodayMinutes: number;
  dailyLimitMinutes: number;
  sessionsToday: number;
  pid: number;
  updatedAt: string;
  /** Czy worker daje znaki zycia (heartbeat mlodszy niz 5 minut). */
  alive: boolean;
  /**
   * Werdykt kontroli przez Web API Spotify. Odpowiada na inne pytanie niz
   * `state`: tamten mowi, co worker ROBI, ten - czy Spotify to potwierdza.
   */
  healthState: string;
  healthDetail: string;
  healthCheckedAt: string | null;
}

interface StatusRow extends RowDataPacket {
  state: string;
  detail: string;
  playlist_name: string;
  device_name: string;
  track_title: string;
  track_artist: string;
  phase_ends_at: Date | null;
  listened_today_minutes: number;
  daily_limit_minutes: number;
  sessions_today: number;
  pid: number;
  updated_at: Date;
  health_state: string | null;
  health_detail: string | null;
  health_checked_at: Date | null;
}

export async function getWorkerStatus(): Promise<WorkerStatus | null> {
  const row = await queryOne<StatusRow>('SELECT * FROM worker_status WHERE id = 1');
  if (!row) return null;

  const updatedAt = new Date(row.updated_at);
  return {
    state: row.state,
    detail: row.detail,
    playlistName: row.playlist_name,
    deviceName: row.device_name,
    trackTitle: row.track_title,
    trackArtist: row.track_artist,
    phaseEndsAt: row.phase_ends_at ? new Date(row.phase_ends_at).toISOString() : null,
    listenedTodayMinutes: Number(row.listened_today_minutes),
    dailyLimitMinutes: Number(row.daily_limit_minutes),
    sessionsToday: Number(row.sessions_today),
    pid: Number(row.pid),
    updatedAt: updatedAt.toISOString(),
    // worker aktualizuje status przy kazdym cyklu; cisza dluzsza niz 5 minut
    // oznacza, ze proces nie zyje albo utknal
    alive: Date.now() - updatedAt.getTime() < 5 * 60 * 1000,
    // kolumny doszly pozniej, wiec baza sprzed aktualizacji zwroci tu null;
    // 'off' znaczy dokladnie to samo co brak kontroli, wiec pasuje jako zapas
    healthState: row.health_state ?? 'off',
    healthDetail: row.health_detail ?? '',
    healthCheckedAt: row.health_checked_at
      ? new Date(row.health_checked_at).toISOString()
      : null,
  };
}

export interface Totals {
  minutesToday: number;
  minutesWeek: number;
  minutesMonth: number;
  minutesAllTime: number;
  sessionsAllTime: number;
  tracksAllTime: number;
  distinctTracks: number;
  distinctArtists: number;
}

interface TotalsRow extends RowDataPacket {
  minutes_today: number | null;
  minutes_week: number | null;
  minutes_month: number | null;
  minutes_all: number | null;
  sessions_all: number | null;
}

interface TrackTotalsRow extends RowDataPacket {
  plays: number | null;
  distinct_tracks: number | null;
  distinct_artists: number | null;
}

export async function getTotals(): Promise<Totals> {
  const sessions = await queryOne<TotalsRow>(`
    SELECT
      SUM(CASE WHEN DATE(started_at) = CURDATE() THEN played_seconds ELSE 0 END) / 60 AS minutes_today,
      SUM(CASE WHEN started_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)  THEN played_seconds ELSE 0 END) / 60 AS minutes_week,
      SUM(CASE WHEN started_at >= DATE_SUB(NOW(), INTERVAL 30 DAY) THEN played_seconds ELSE 0 END) / 60 AS minutes_month,
      SUM(played_seconds) / 60 AS minutes_all,
      COUNT(*) AS sessions_all
    FROM listening_sessions
  `);

  const tracks = await queryOne<TrackTotalsRow>(`
    SELECT
      COUNT(*) AS plays,
      COUNT(DISTINCT CONCAT(title, '|', artist)) AS distinct_tracks,
      COUNT(DISTINCT artist) AS distinct_artists
    FROM track_plays
  `);

  return {
    minutesToday: Number(sessions?.minutes_today ?? 0),
    minutesWeek: Number(sessions?.minutes_week ?? 0),
    minutesMonth: Number(sessions?.minutes_month ?? 0),
    minutesAllTime: Number(sessions?.minutes_all ?? 0),
    sessionsAllTime: Number(sessions?.sessions_all ?? 0),
    tracksAllTime: Number(tracks?.plays ?? 0),
    distinctTracks: Number(tracks?.distinct_tracks ?? 0),
    distinctArtists: Number(tracks?.distinct_artists ?? 0),
  };
}

export interface TopTrack {
  title: string;
  artist: string;
  plays: number;
  minutes: number;
}

interface TopTrackRow extends RowDataPacket {
  title: string;
  artist: string;
  plays: number;
  seconds: number;
}

export async function getTopTracks(days: DayRange, limit = 20): Promise<TopTrack[]> {
  const since = sinceClause('started_at', days);
  const rows = await query<TopTrackRow>(
    `SELECT title, artist, COUNT(*) AS plays, SUM(played_seconds) AS seconds
       FROM track_plays
      WHERE 1 = 1${since.sql}
      GROUP BY title, artist
      ORDER BY plays DESC, seconds DESC
      LIMIT ${Number(limit)}`,
    since.params,
  );

  return rows.map((row) => ({
    title: row.title,
    artist: row.artist,
    plays: Number(row.plays),
    minutes: Number(row.seconds) / 60,
  }));
}

export interface TopPlaylist {
  playlistId: string;
  name: string;
  sessions: number;
  minutes: number;
}

interface TopPlaylistRow extends RowDataPacket {
  playlist_id: string;
  playlist_name: string;
  sessions: number;
  seconds: number;
}

export async function getTopPlaylists(days: DayRange, limit = 20): Promise<TopPlaylist[]> {
  const since = sinceClause('started_at', days);
  const rows = await query<TopPlaylistRow>(
    `SELECT playlist_id, MAX(playlist_name) AS playlist_name,
            COUNT(*) AS sessions, SUM(played_seconds) AS seconds
       FROM listening_sessions
      WHERE 1 = 1${since.sql}
      GROUP BY playlist_id
      ORDER BY seconds DESC
      LIMIT ${Number(limit)}`,
    since.params,
  );

  return rows.map((row) => ({
    playlistId: row.playlist_id,
    name: row.playlist_name,
    sessions: Number(row.sessions),
    minutes: Number(row.seconds) / 60,
  }));
}

export interface TopDevice {
  name: string;
  kind: string;
  sessions: number;
  minutes: number;
}

interface TopDeviceRow extends RowDataPacket {
  device_name: string;
  device_kind: string;
  sessions: number;
  seconds: number;
}

export async function getTopDevices(days: DayRange): Promise<TopDevice[]> {
  const since = sinceClause('started_at', days);
  const rows = await query<TopDeviceRow>(
    `SELECT device_name, MAX(device_kind) AS device_kind,
            COUNT(*) AS sessions, SUM(played_seconds) AS seconds
       FROM listening_sessions
      WHERE device_name <> ''${since.sql}
      GROUP BY device_name
      ORDER BY seconds DESC`,
    since.params,
  );

  return rows.map((row) => ({
    name: row.device_name,
    kind: row.device_kind,
    sessions: Number(row.sessions),
    minutes: Number(row.seconds) / 60,
  }));
}

export interface DailyPoint {
  day: string;
  minutes: number;
  sessions: number;
}

interface DailyRow extends RowDataPacket {
  day: string;
  seconds: number;
  sessions: number;
}

export async function getDailyBreakdown(days = 30): Promise<DailyPoint[]> {
  const rows = await query<DailyRow>(
    `SELECT DATE_FORMAT(started_at, '%Y-%m-%d') AS day,
            SUM(played_seconds) AS seconds, COUNT(*) AS sessions
       FROM listening_sessions
      WHERE started_at >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
      GROUP BY day
      ORDER BY day ASC`,
    [days],
  );

  return rows.map((row) => ({
    day: row.day,
    minutes: Number(row.seconds) / 60,
    sessions: Number(row.sessions),
  }));
}

export interface RecentSession {
  id: number;
  playlistName: string;
  deviceName: string;
  startedAt: string;
  endedAt: string | null;
  minutes: number;
  skips: number;
  seeks: number;
  microPauses: number;
  endReason: string;
}

interface RecentSessionRow extends RowDataPacket {
  id: number;
  playlist_name: string;
  device_name: string;
  started_at: Date;
  ended_at: Date | null;
  played_seconds: number;
  skips: number;
  seeks: number;
  micro_pauses: number;
  end_reason: string;
}

export async function getRecentSessions(limit = 15): Promise<RecentSession[]> {
  const rows = await query<RecentSessionRow>(
    `SELECT id, playlist_name, device_name, started_at, ended_at,
            played_seconds, skips, seeks, micro_pauses, end_reason
       FROM listening_sessions
      ORDER BY started_at DESC
      LIMIT ${Number(limit)}`,
  );

  return rows.map((row) => ({
    id: Number(row.id),
    playlistName: row.playlist_name,
    deviceName: row.device_name,
    startedAt: new Date(row.started_at).toISOString(),
    endedAt: row.ended_at ? new Date(row.ended_at).toISOString() : null,
    minutes: Number(row.played_seconds) / 60,
    skips: Number(row.skips),
    seeks: Number(row.seeks),
    microPauses: Number(row.micro_pauses),
    endReason: row.end_reason,
  }));
}

export interface EventEntry {
  id: number;
  level: string;
  kind: string;
  message: string;
  createdAt: string;
}

interface EventRow extends RowDataPacket {
  id: number;
  level: string;
  kind: string;
  message: string;
  created_at: Date;
}

export async function getEvents(limit = 100): Promise<EventEntry[]> {
  const rows = await query<EventRow>(
    `SELECT id, level, kind, message, created_at
       FROM events
      ORDER BY created_at DESC
      LIMIT ${Number(limit)}`,
  );

  return rows.map((row) => ({
    id: Number(row.id),
    level: row.level,
    kind: row.kind,
    message: row.message,
    createdAt: new Date(row.created_at).toISOString(),
  }));
}
