/**
 * Wczytanie i walidacja konfiguracji z pliku .env.
 * Wszystko poza adresem e-mail ma sensowne wartosci domyslne.
 */
import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';
import { parseHHMM } from '../util/time.js';

loadDotenv();

/** "true"/"1"/"yes"/"on" -> true; puste -> wartosc domyslna. */
const boolish = (defaultValue: boolean) =>
  z
    .string()
    .optional()
    .transform((raw) => {
      if (raw === undefined || raw.trim() === '') return defaultValue;
      return ['true', '1', 'yes', 'y', 'on', 'tak'].includes(raw.trim().toLowerCase());
    });

/** Liczba z .env z wartoscia domyslna dla pustego wpisu. */
const numeric = (defaultValue: number) =>
  z
    .string()
    .optional()
    .transform((raw) => (raw === undefined || raw.trim() === '' ? defaultValue : Number(raw)))
    .pipe(z.number({ invalid_type_error: 'oczekiwano liczby' }).finite());

/** Tekst z .env z wartoscia domyslna dla pustego wpisu. */
const text = (defaultValue: string) =>
  z
    .string()
    .optional()
    .transform((raw) => (raw === undefined || raw.trim() === '' ? defaultValue : raw.trim()));

const EnvSchema = z.object({
  // konto
  SPOTIFY_EMAIL: z.string().trim().min(3, 'SPOTIFY_EMAIL jest wymagany').email('SPOTIFY_EMAIL musi byc poprawnym adresem e-mail'),
  SPOTIFY_PASSWORD: text(''),

  // kontrola przez Web API Spotify, drugie zrodlo prawdy o odtwarzaniu
  SPOTIFY_API_ENABLED: boolish(false),
  SPOTIFY_CLIENT_ID: text(''),
  SPOTIFY_CLIENT_SECRET: text(''),
  SPOTIFY_REFRESH_TOKEN: text(''),
  SPOTIFY_REDIRECT_URI: text('http://127.0.0.1:8888/callback'),
  // co ile minut pytac Spotify o stan odtwarzania w trakcie sesji
  SPOTIFY_API_CHECK_MINUTES: numeric(5).pipe(z.number().int().min(1).max(120)),
  // ile minut ciszy w historii Spotify wolno uznac za normalne opoznienie
  SPOTIFY_API_SCROBBLE_GRACE_MINUTES: numeric(25).pipe(z.number().int().min(5).max(240)),
  // po ilu potwierdzonych problemach z rzedu przerwac sesje i wstac od nowa
  SPOTIFY_API_FAIL_LIMIT: numeric(3).pipe(z.number().int().min(1).max(20)),
  SPOTIFY_API_AUTO_RECOVER: boolish(true),

  // przegladarka
  HEADLESS: boolish(false),
  // Windows: okno Chrome zjezdza poza ekran i znika z paska zadan.
  // Na Linuksie bez znaczenia, tam od widocznosci jest Xvfb.
  HIDE_BROWSER_WINDOW: boolish(true),
  BROWSER_CHANNEL: text('chrome'),
  CHROME_EXECUTABLE_PATH: text(''),
  MUTE_AUDIO: boolish(true),
  NO_SANDBOX: boolish(true),
  PROFILE_DIR: text('./data/profile'),
  PLAYER_VOLUME: numeric(0.35).pipe(z.number().min(0).max(1)),
  NAV_TIMEOUT_MS: numeric(60_000).pipe(z.number().int().min(5_000)),
  SLOW_MO_MS: numeric(0).pipe(z.number().int().min(0)),

  // pliki i logi
  MUSIC_FILE: text('./music.json'),
  DATA_DIR: text('./data'),
  LOG_LEVEL: text('info').pipe(z.enum(['debug', 'info', 'warn', 'error'])),
  LOG_FILE: text('./logs/app.log'),
  TZ: text('Europe/Warsaw'),

  // dlugosc sesji
  SESSION_MIN_MINUTES: numeric(35).pipe(z.number().int().min(1)),
  SESSION_MAX_MINUTES: numeric(110).pipe(z.number().int().min(1)),

  // przerwy miedzy sesjami
  BREAK_MIN_MINUTES: numeric(7).pipe(z.number().int().min(0)),
  BREAK_MAX_MINUTES: numeric(40).pipe(z.number().int().min(0)),
  LONG_BREAK_EVERY_SESSIONS: numeric(4).pipe(z.number().int().min(0)),
  LONG_BREAK_MIN_MINUTES: numeric(70).pipe(z.number().int().min(0)),
  LONG_BREAK_MAX_MINUTES: numeric(180).pipe(z.number().int().min(0)),

  // przerwy w trakcie sluchania
  MICRO_PAUSE_CHANCE: numeric(0.18).pipe(z.number().min(0).max(1)),
  MICRO_PAUSE_MIN_SECONDS: numeric(20).pipe(z.number().int().min(1)),
  MICRO_PAUSE_MAX_SECONDS: numeric(210).pipe(z.number().int().min(1)),
  SKIP_TRACK_CHANCE: numeric(0.12).pipe(z.number().min(0).max(1)),

  // symulacja urzadzen i zachowan czlowieka
  PERSONAS_ENABLED: boolish(true),
  SEEK_ENABLED: boolish(true),

  // ustepowanie miejsca, gdy konto gra na innym urzadzeniu
  YIELD_ON_FOREIGN_DEVICE: boolish(true),
  YIELD_RECHECK_MINUTES: numeric(10).pipe(z.number().int().min(1).max(120)),

  // limity dobowe i godziny ciszy
  DAILY_MAX_LISTEN_MINUTES: numeric(600).pipe(z.number().int().min(1).max(1440)),
  QUIET_HOURS_START: text('01:30'),
  QUIET_HOURS_END: text('08:20'),
  QUIET_HOURS_JITTER_MINUTES: numeric(40).pipe(z.number().int().min(0).max(180)),

  // godziny pracy: odwrotnosc ciszy nocnej, program gra WYLACZNIE w tym oknie
  ACTIVE_HOURS_ENABLED: boolish(false),
  ACTIVE_HOURS_START: text('00:00'),
  ACTIVE_HOURS_END: text('08:00'),
  ACTIVE_HOURS_JITTER_MINUTES: numeric(0).pipe(z.number().int().min(0).max(120)),

  // wybor playlist
  NO_REPEAT_WINDOW: numeric(1).pipe(z.number().int().min(0)),
  SHUFFLE: boolish(true),
  REPEAT_CONTEXT: boolish(true),

  // odpornosc na bledy
  HEALTH_CHECK_MIN_SECONDS: numeric(45).pipe(z.number().int().min(10)),
  HEALTH_CHECK_MAX_SECONDS: numeric(120).pipe(z.number().int().min(10)),
  MAX_CONSECUTIVE_FAILURES: numeric(5).pipe(z.number().int().min(1)),
  FAILURE_COOLDOWN_MINUTES: numeric(15).pipe(z.number().int().min(1)),

  // OTP
  OTP_FILE: text('./data/otp.txt'),
  OTP_TIMEOUT_MINUTES: numeric(15).pipe(z.number().int().min(1)),

  // obchodzenie recaptcha przez CapMonster Cloud
  CAPTCHA_BYPASS_ENABLED: boolish(false),
  CAPMONSTER_API_KEY: text(''),

  // powiadomienia webhook (Discord albo dowolny endpoint HTTP)
  WEBHOOK_ENABLED: boolish(false),
  WEBHOOK_URL: text(''),
  WEBHOOK_FORMAT: text('auto').pipe(z.enum(['auto', 'discord', 'json'])),
  WEBHOOK_USERNAME: text('spotify-wrapped-boost'),
  WEBHOOK_MIN_LEVEL: text('warn').pipe(z.enum(['info', 'warn', 'error'])),
  WEBHOOK_PING_LEVEL: text('warn').pipe(z.enum(['info', 'warn', 'error'])),
  WEBHOOK_COOLDOWN_MINUTES: numeric(10).pipe(z.number().int().min(0).max(1440)),
  DISCORD_USER_ID: text(''),

  // panel webowy
  PANEL: boolish(false),
  PANEL_PORT: numeric(3000).pipe(z.number().int().min(1).max(65535)),
  PANEL_HOST: text('127.0.0.1'),

  // sterowanie z panelu, jak czesto worker sprawdza polecenia
  CONTROL_POLL_SECONDS: numeric(15).pipe(z.number().int().min(5).max(300)),

  // baza danych
  DB_ENABLED: boolish(false),
  DB_HOST: text('127.0.0.1'),
  DB_PORT: numeric(3306).pipe(z.number().int().min(1).max(65535)),
  DB_USER: text('spotify'),
  DB_PASSWORD: text(''),
  DB_NAME: text('spotify_wrapped_boost'),
});

export type Env = z.infer<typeof EnvSchema> & {
  /** Godziny ciszy przeliczone na minuty od polnocy. */
  quietStartMinute: number;
  quietEndMinute: number;
  /** Godziny pracy przeliczone na minuty od polnocy (gdy ACTIVE_HOURS_ENABLED). */
  activeStartMinute: number;
  activeEndMinute: number;
};

export class ConfigError extends Error {}

/**
 * Dodatkowe reguly, ktorych nie da sie wyrazic pojedynczym polem schematu -
 * glownie spojnosc par min/max.
 */
function assertConsistency(env: z.infer<typeof EnvSchema>): void {
  const pairs: Array<[string, number, string, number]> = [
    ['SESSION_MIN_MINUTES', env.SESSION_MIN_MINUTES, 'SESSION_MAX_MINUTES', env.SESSION_MAX_MINUTES],
    ['BREAK_MIN_MINUTES', env.BREAK_MIN_MINUTES, 'BREAK_MAX_MINUTES', env.BREAK_MAX_MINUTES],
    ['LONG_BREAK_MIN_MINUTES', env.LONG_BREAK_MIN_MINUTES, 'LONG_BREAK_MAX_MINUTES', env.LONG_BREAK_MAX_MINUTES],
    ['MICRO_PAUSE_MIN_SECONDS', env.MICRO_PAUSE_MIN_SECONDS, 'MICRO_PAUSE_MAX_SECONDS', env.MICRO_PAUSE_MAX_SECONDS],
    ['HEALTH_CHECK_MIN_SECONDS', env.HEALTH_CHECK_MIN_SECONDS, 'HEALTH_CHECK_MAX_SECONDS', env.HEALTH_CHECK_MAX_SECONDS],
  ];

  for (const [minName, minValue, maxName, maxValue] of pairs) {
    if (minValue > maxValue) {
      throw new ConfigError(`${minName} (${minValue}) nie moze byc wieksze niz ${maxName} (${maxValue})`);
    }
  }

  if (env.SESSION_MIN_MINUTES > env.DAILY_MAX_LISTEN_MINUTES) {
    throw new ConfigError(
      `SESSION_MIN_MINUTES (${env.SESSION_MIN_MINUTES}) przekracza DAILY_MAX_LISTEN_MINUTES ` +
        `(${env.DAILY_MAX_LISTEN_MINUTES}), zadna sesja nigdy by sie nie zaczela`,
    );
  }

  // panel rozmawia z workerem wylacznie przez baze, wiec bez bazy nie ma panelu
  if (env.PANEL && !env.DB_ENABLED) {
    throw new ConfigError(
      'PANEL=true wymaga DB_ENABLED=true, panel wymienia dane z workerem przez baze danych. ' +
        'Ustaw DB_ENABLED=true i uzupelnij DB_HOST/DB_USER/DB_PASSWORD/DB_NAME.',
    );
  }

  if (env.PANEL_HOST !== '127.0.0.1' && env.PANEL_HOST !== '0.0.0.0' && env.PANEL_HOST !== 'localhost') {
    throw new ConfigError(
      `PANEL_HOST musi byc 127.0.0.1 (tylko lokalnie) albo 0.0.0.0 (z sieci), a jest "${env.PANEL_HOST}"`,
    );
  }

  // kontrola przez Web API wymaga kompletu trzech kluczy; brak ktoregokolwiek
  // znaczy, ze `npm run spotify:auth` nie zostal jeszcze przeprowadzony do konca
  if (env.SPOTIFY_API_ENABLED) {
    const missing = (
      [
        ['SPOTIFY_CLIENT_ID', env.SPOTIFY_CLIENT_ID],
        ['SPOTIFY_CLIENT_SECRET', env.SPOTIFY_CLIENT_SECRET],
        ['SPOTIFY_REFRESH_TOKEN', env.SPOTIFY_REFRESH_TOKEN],
      ] as const
    )
      .filter(([, value]) => value === '')
      .map(([name]) => name);

    if (missing.length > 0) {
      throw new ConfigError(
        `SPOTIFY_API_ENABLED=true wymaga uzupelnienia: ${missing.join(', ')}.\n` +
          'Zaloz aplikacje na https://developer.spotify.com/dashboard (Redirect URI: ' +
          `${env.SPOTIFY_REDIRECT_URI}), wpisz jej klucze do .env i uruchom:  npm run spotify:auth`,
      );
    }
  }

  // adres powrotny musi byc petla zwrotna z jawnym IP, Spotify nie przyjmuje
  // juz ani "localhost", ani zwyklego http na obcym hoscie
  if (!/^https:\/\//i.test(env.SPOTIFY_REDIRECT_URI) && !/^http:\/\/127\.0\.0\.1(:\d+)?\//.test(env.SPOTIFY_REDIRECT_URI)) {
    throw new ConfigError(
      `SPOTIFY_REDIRECT_URI musi byc adresem https albo petla zwrotna http://127.0.0.1:PORT/..., ` +
        `a jest "${env.SPOTIFY_REDIRECT_URI}". Spotify odrzuca "localhost".`,
    );
  }

  if (env.CAPTCHA_BYPASS_ENABLED && !env.CAPMONSTER_API_KEY) {
    throw new ConfigError(
      'CAPTCHA_BYPASS_ENABLED=true wymaga CAPMONSTER_API_KEY (klucz z https://dash.capmonster.cloud/).',
    );
  }

  if (env.WEBHOOK_ENABLED) {
    if (!env.WEBHOOK_URL) {
      throw new ConfigError(
        'WEBHOOK_ENABLED=true wymaga WEBHOOK_URL. W Discordzie: ustawienia kanalu -> ' +
          'Integracje -> Webhooki -> Nowy webhook -> Kopiuj adres URL webhooka.',
      );
    }
    if (!/^https?:\/\//i.test(env.WEBHOOK_URL)) {
      throw new ConfigError(`WEBHOOK_URL musi zaczynac sie od http:// albo https://, a jest "${env.WEBHOOK_URL}"`);
    }
    // id uzytkownika Discorda to sam ciag cyfr; wklejenie "@nick" jest czestym bledem
    if (env.DISCORD_USER_ID && !/^\d{15,25}$/.test(env.DISCORD_USER_ID)) {
      throw new ConfigError(
        `DISCORD_USER_ID musi byc samym ciagiem cyfr (np. 284567891234567890), a jest "${env.DISCORD_USER_ID}". ` +
          'Wlacz w Discordzie Ustawienia -> Zaawansowane -> Tryb dewelopera, kliknij swoj profil prawym ' +
          'przyciskiem i wybierz "Kopiuj ID uzytkownika".',
      );
    }
  }
}

/**
 * Sprawdza okno godzin pracy.
 * Osobno od `assertConsistency`, bo operuje juz na minutach od polnocy.
 */
function assertActiveWindow(
  env: z.infer<typeof EnvSchema>,
  startMinute: number,
  endMinute: number,
): void {
  if (!env.ACTIVE_HOURS_ENABLED) return;

  if (startMinute === endMinute) {
    throw new ConfigError(
      `ACTIVE_HOURS_START i ACTIVE_HOURS_END sa identyczne (${env.ACTIVE_HOURS_START}), ` +
        'okno pracy mialoby zerowa dlugosc i program nigdy by nie zagral. ' +
        'Na calodobowa prace ustaw ACTIVE_HOURS_ENABLED=false.',
    );
  }

  const lengthMinutes =
    endMinute > startMinute ? endMinute - startMinute : 1440 - startMinute + endMinute;

  if (lengthMinutes < 10) {
    throw new ConfigError(
      `Okno godzin pracy (${env.ACTIVE_HOURS_START}-${env.ACTIVE_HOURS_END}) ma tylko ` +
        `${lengthMinutes} min. Krotsze odtworzenia i tak nie licza sie w statystykach Spotify.`,
    );
  }

  if (env.ACTIVE_HOURS_JITTER_MINUTES * 2 >= lengthMinutes) {
    throw new ConfigError(
      `ACTIVE_HOURS_JITTER_MINUTES (${env.ACTIVE_HOURS_JITTER_MINUTES}) jest za duze wobec ` +
        `okna pracy o dlugosci ${lengthMinutes} min, losowanie moglo by je zamknac calkowicie.`,
    );
  }
}

let cached: Env | null = null;

/** Zwraca zwalidowana konfiguracje (wynik jest cache'owany). */
export function loadEnv(): Env {
  if (cached) return cached;

  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new ConfigError(`Bledna konfiguracja w pliku .env:\n${details}`);
  }

  assertConsistency(parsed.data);

  const quietStartMinute = parseHHMM(parsed.data.QUIET_HOURS_START);
  const quietEndMinute = parseHHMM(parsed.data.QUIET_HOURS_END);
  const activeStartMinute = parseHHMM(parsed.data.ACTIVE_HOURS_START);
  const activeEndMinute = parseHHMM(parsed.data.ACTIVE_HOURS_END);

  assertActiveWindow(parsed.data, activeStartMinute, activeEndMinute);

  // strefa czasowa musi byc ustawiona zanim cokolwiek policzy godziny lokalne
  process.env.TZ = parsed.data.TZ;

  cached = {
    ...parsed.data,
    quietStartMinute,
    quietEndMinute,
    activeStartMinute,
    activeEndMinute,
  };
  return cached;
}
