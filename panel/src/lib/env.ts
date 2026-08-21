/**
 * Konfiguracja panelu czytana z GLOWNEGO pliku .env projektu.
 *
 * Panel i worker maja miec jedno zrodlo prawdy, port, dane bazy i sekret
 * sesji siedza w .env w katalogu nadrzednym. Dzieki temu nie da sie
 * doprowadzic do sytuacji, w ktorej panel puka do innej bazy niz worker.
 *
 * Ten modul jest importowany jako pierwszy wszedzie tam, gdzie potrzebne sa
 * zmienne srodowiskowe, bo Auth.js czyta AUTH_SECRET juz przy ladowaniu modulu.
 */
import { config as loadDotenv } from 'dotenv';
import { resolve } from 'node:path';

// panel dziala z katalogu panel/, wiec .env lezy pietro wyzej
loadDotenv({ path: resolve(process.cwd(), '..', '.env') });
// zapasowo takze .env w samym panelu (przydatne przy pracy lokalnej)
loadDotenv({ path: resolve(process.cwd(), '.env') });

function text(name: string, fallback: string): string {
  const value = process.env[name];
  return value === undefined || value.trim() === '' ? fallback : value.trim();
}

function number(name: string, fallback: number): number {
  const parsed = Number(text(name, String(fallback)));
  return Number.isFinite(parsed) ? parsed : fallback;
}

function bool(name: string, fallback: boolean): boolean {
  const value = process.env[name];
  if (value === undefined || value.trim() === '') return fallback;
  return ['true', '1', 'yes', 'y', 'on', 'tak'].includes(value.trim().toLowerCase());
}

export const panelEnv = {
  enabled: bool('PANEL', false),
  port: number('PANEL_PORT', 3000),
  host: text('PANEL_HOST', '127.0.0.1'),

  db: {
    host: text('DB_HOST', '127.0.0.1'),
    port: number('DB_PORT', 3306),
    user: text('DB_USER', 'spotify'),
    password: text('DB_PASSWORD', ''),
    database: text('DB_NAME', 'spotify_wrapped_boost'),
  },

  /** Sciezki wspoldzielone z workerem, panel czyta i edytuje te same pliki. */
  musicFile: resolve(process.cwd(), '..', text('MUSIC_FILE', './music.json').replace(/^\.\//, '')),
  logFile: resolve(process.cwd(), '..', text('LOG_FILE', './logs/app.log').replace(/^\.\//, '')),
  dataDir: resolve(process.cwd(), '..', text('DATA_DIR', './data').replace(/^\.\//, '')),

  /** Ustawienia workera pokazywane w panelu jako podsumowanie. */
  dailyLimitMinutes: number('DAILY_MAX_LISTEN_MINUTES', 600),
  quietStart: text('QUIET_HOURS_START', '01:30'),
  quietEnd: text('QUIET_HOURS_END', '08:20'),
  controlPollSeconds: number('CONTROL_POLL_SECONDS', 15),

  /**
   * Godziny pracy, czyli odwrotnosc ciszy nocnej. Gdy wlaczone, worker gra
   * wylacznie w tym oknie, a cisza nocna przestaje obowiazywac.
   */
  activeHours: {
    enabled: bool('ACTIVE_HOURS_ENABLED', false),
    start: text('ACTIVE_HOURS_START', '00:00'),
    end: text('ACTIVE_HOURS_END', '08:00'),
    jitterMinutes: number('ACTIVE_HOURS_JITTER_MINUTES', 0),
  },

  /**
   * Kontrola przez Web API Spotify. Klucze zostaja w .env, panel pokazuje
   * wylacznie to, czy kontrola w ogole dziala i jak czesto pyta.
   */
  spotifyApi: {
    enabled: bool('SPOTIFY_API_ENABLED', false),
    checkMinutes: number('SPOTIFY_API_CHECK_MINUTES', 5),
    scrobbleGraceMinutes: number('SPOTIFY_API_SCROBBLE_GRACE_MINUTES', 25),
    failLimit: number('SPOTIFY_API_FAIL_LIMIT', 3),
    autoRecover: bool('SPOTIFY_API_AUTO_RECOVER', true),
  },

  /** Powiadomienia webhook. Sam adres zostaje w .env, panel pokazuje sam fakt. */
  webhook: {
    enabled: bool('WEBHOOK_ENABLED', false),
    minLevel: text('WEBHOOK_MIN_LEVEL', 'warn'),
    pingLevel: text('WEBHOOK_PING_LEVEL', 'warn'),
    discordUserId: text('DISCORD_USER_ID', ''),
    cooldownMinutes: number('WEBHOOK_COOLDOWN_MINUTES', 10),
  },
} as const;

/** Auth.js wymaga sekretu; brak zatrzymuje panel z czytelnym komunikatem. */
export function requireAuthSecret(): string {
  const secret = text('AUTH_SECRET', '');
  if (!secret) {
    throw new Error(
      'Brak AUTH_SECRET w .env, panel nie ma czym podpisac sesji logowania.\n' +
        'Wygeneruj sekret:  openssl rand -base64 32',
    );
  }
  return secret;
}
