/**
 * npm run check, kontrola konfiguracji przed pierwszym uruchomieniem.
 *
 * Sprawdza .env, music.json, rozklad prawdopodobienstw, polaczenie z baza
 * i obecnosc przegladarki. Nic nie uruchamia i niczego nie zapisuje.
 */
import { existsSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { ConfigError, loadEnv } from '../config/env.js';
import { loadPlaylists } from '../config/playlists.js';
import { closePool, testConnection } from '../db/pool.js';
import { PlaylistPicker } from '../core/picker.js';
import { DEVICE_PERSONAS } from '../core/persona.js';
import { createSpotifyApi } from '../core/spotify-api.js';
import { configureLogger, createLogger } from '../util/logger.js';
import { formatMinuteOfDay } from '../util/time.js';

const OK = '  [ok]  ';
const WARN = '  [!]   ';
const FAIL = '  [x]   ';

function heading(title: string): void {
  console.log(`\n${title}\n${'-'.repeat(title.length)}`);
}

async function main(): Promise<void> {
  // w trybie kontroli logi z bibliotek tylko przeszkadzaja
  configureLogger({ level: 'error', file: null });

  let problems = 0;

  heading('Konfiguracja (.env)');
  const env = loadEnv();
  console.log(`${OK}E-mail konta: ${env.SPOTIFY_EMAIL}`);
  console.log(
    `${OK}Metoda logowania: ${env.SPOTIFY_PASSWORD ? 'haslo z .env' : 'kod jednorazowy z e-maila'}`,
  );
  console.log(`${OK}Strefa czasowa: ${env.TZ}`);
  console.log(`${OK}Przegladarka: ${env.BROWSER_CHANNEL} (headless: ${env.HEADLESS})`);

  if (process.platform === 'win32') {
    console.log(
      `${OK}Okno Chrome: ${env.HIDE_BROWSER_WINDOW ? 'ukryte (poza ekranem, bez paska zadan)' : 'widoczne'}`,
    );
  } else if (env.HIDE_BROWSER_WINDOW) {
    console.log(
      `${OK}HIDE_BROWSER_WINDOW dziala tylko na Windowsie, tutaj okno chowa Xvfb`,
    );
  }

  if (env.HEADLESS) {
    console.log(
      `${WARN}HEADLESS=true zwykle uniemozliwia odtwarzanie, Widevine (DRM) nie dziala\n` +
        `        w trybie bezokienkowym. Na VPS zostaw HEADLESS=false i uruchom pod xvfb-run.`,
    );
  }

  heading('Playlisty (music.json)');
  const playlists = loadPlaylists(env.MUSIC_FILE);
  const picker = new PlaylistPicker(playlists, env.NO_REPEAT_WINDOW);

  for (const playlist of playlists) {
    const status = playlist.weight > 0 ? OK : WARN;
    const share =
      playlist.weight > 0 ? `${playlist.effectiveChance.toFixed(2)}%` : 'wylaczona';
    const custom =
      playlist.minMinutes || playlist.maxMinutes
        ? `  (sesja ${playlist.minMinutes ?? '-'}-${playlist.maxMinutes ?? '-'} min)`
        : '';
    console.log(`${status}${playlist.name.padEnd(24)} ${share.padStart(9)}${custom}`);
    console.log(`        ${playlist.url}`);
  }

  const declared = playlists.filter((p) => p.weight > 0).reduce((sum, p) => sum + p.chance, 0);
  if (Math.abs(declared - 100) > 0.01) {
    console.log(
      `${WARN}Podane szanse sumuja sie do ${declared}%, nie do 100%, ` +
        `program przeliczyl je proporcjonalnie (kolumna wyzej).`,
    );
  }
  console.log(
    `${OK}Blokada powtorzen: ostatnie ${picker.effectiveWindow} z ${playlists.filter((p) => p.weight > 0).length} aktywnych`,
  );

  heading('Harmonogram doby');
  console.log(
    `${OK}Sesja: ${env.SESSION_MIN_MINUTES}-${env.SESSION_MAX_MINUTES} min | ` +
      `przerwa: ${env.BREAK_MIN_MINUTES}-${env.BREAK_MAX_MINUTES} min`,
  );
  console.log(
    `${OK}Dluzsza przerwa co ${env.LONG_BREAK_EVERY_SESSIONS} sesji: ` +
      `${env.LONG_BREAK_MIN_MINUTES}-${env.LONG_BREAK_MAX_MINUTES} min`,
  );
  console.log(
    `${OK}Limit dobowy: ${env.DAILY_MAX_LISTEN_MINUTES} min ` +
      `(${(env.DAILY_MAX_LISTEN_MINUTES / 60).toFixed(1)} h)`,
  );

  // godziny pracy i cisza nocna wykluczaja sie wzajemnie, obowiazuje jedno z nich
  let availableMinutes: number;

  if (env.ACTIVE_HOURS_ENABLED) {
    const windowMinutes =
      env.activeEndMinute > env.activeStartMinute
        ? env.activeEndMinute - env.activeStartMinute
        : 1440 - env.activeStartMinute + env.activeEndMinute;
    availableMinutes = windowMinutes;

    console.log(
      `${OK}Godziny pracy: ${formatMinuteOfDay(env.activeStartMinute)}-${formatMinuteOfDay(env.activeEndMinute)} ` +
        `(${(windowMinutes / 60).toFixed(1)} h na dobe, losowe przesuniecie +/-${env.ACTIVE_HOURS_JITTER_MINUTES} min)`,
    );
    console.log(`${OK}Cisza nocna: nieaktywna, zastapiona godzinami pracy`);

    if (env.SESSION_MIN_MINUTES > windowMinutes) {
      console.log(
        `${WARN}SESSION_MIN_MINUTES (${env.SESSION_MIN_MINUTES}) przekracza dlugosc okna pracy ` +
          `(${windowMinutes} min), kazda sesja bedzie przycinana do konca okna.`,
      );
    }
    if (env.DAILY_MAX_LISTEN_MINUTES > windowMinutes) {
      console.log(
        `${WARN}DAILY_MAX_LISTEN_MINUTES (${env.DAILY_MAX_LISTEN_MINUTES}) jest wieksze niz okno pracy ` +
          `(${windowMinutes} min), limit dobowy nigdy nie zadziala. To okno wyznacza gorna granice.`,
      );
    }
  } else {
    const quietMinutes =
      env.quietEndMinute > env.quietStartMinute
        ? env.quietEndMinute - env.quietStartMinute
        : 1440 - env.quietStartMinute + env.quietEndMinute;
    availableMinutes = 1440 - quietMinutes;

    console.log(
      `${OK}Cisza nocna: ${formatMinuteOfDay(env.quietStartMinute)}-${formatMinuteOfDay(env.quietEndMinute)} ` +
        `(losowe przesuniecie +/-${env.QUIET_HOURS_JITTER_MINUTES} min)`,
    );
    console.log(
      `${OK}Godziny pracy: wylaczone (ACTIVE_HOURS_ENABLED=false), program pracuje calodobowo ` +
        `poza cisza nocna`,
    );
  }

  if (env.DAILY_MAX_LISTEN_MINUTES > availableMinutes * 0.85) {
    console.log(
      `${WARN}Limit dobowy zajmuje ponad 85% dostepnego czasu doby. ` +
        `To wzorzec trudny do obronienia jako naturalny, rozwaz nizsza wartosc.`,
    );
  }

  heading('Symulacja zachowan');
  console.log(`${OK}Persony urzadzen: ${env.PERSONAS_ENABLED ? 'wlaczone' : 'wylaczone'}`);
  if (env.PERSONAS_ENABLED) {
    for (const persona of DEVICE_PERSONAS) {
      console.log(
        `        ${persona.name.padEnd(20)} sesja x${persona.sessionScale} | ` +
          `pomijanie x${persona.skipScale} | przewijanie ${(persona.seekChance * 100).toFixed(0)}%`,
      );
    }
  }
  console.log(`${OK}Przewijanie w utworze: ${env.SEEK_ENABLED ? 'wlaczone' : 'wylaczone'}`);
  console.log(
    `${OK}Ustepowanie innym urzadzeniom: ` +
      `${env.YIELD_ON_FOREIGN_DEVICE ? `tak, sprawdzanie co ${env.YIELD_RECHECK_MINUTES} min` : 'nie'}`,
  );

  heading('Kontrola przez Web API Spotify');
  if (env.SPOTIFY_API_ENABLED) {
    const api = createSpotifyApi(env, createLogger('check'));
    try {
      const profile = await api.profile();
      const who = profile.displayName || 'konto bez nazwy';

      if (profile.product === 'premium') {
        console.log(`${OK}Klucze dzialaja, konto "${who}" ma Premium${profile.country ? ` (${profile.country})` : ''}`);
      } else {
        console.log(`${FAIL}Konto "${who}" nie ma Premium (plan: ${profile.product})`);
        console.log(`        Web player odtwarza muzyke wylacznie na Premium, program nie zagra.`);
        problems += 1;
      }

      console.log(
        `${OK}Kontrola co ${env.SPOTIFY_API_CHECK_MINUTES} min, alarm po ` +
          `${env.SPOTIFY_API_SCROBBLE_GRACE_MINUTES} min bez wpisu w historii Spotify`,
      );
      console.log(
        env.SPOTIFY_API_AUTO_RECOVER
          ? `${OK}Po ${env.SPOTIFY_API_FAIL_LIMIT} potwierdzonych problemach z rzedu program sam wstaje od nowa`
          : `${WARN}SPOTIFY_API_AUTO_RECOVER=false, program tylko zglosi problem i bedzie gral dalej`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.log(`${FAIL}Spotify nie przyjmuje kluczy API`);
      console.log(`        ${message}`);
      console.log(`        Wydaj je od nowa:  npm run spotify:auth`);
      problems += 1;
    }
  } else {
    console.log(
      `${WARN}Wylaczona (SPOTIFY_API_ENABLED=false). Program nie sprawdzi, czy Spotify\n` +
        `        faktycznie zalicza odtwarzanie - o awarii dowiesz sie dopiero z pustych\n` +
        `        statystyk. Wlaczenie:  npm run spotify:auth`,
    );
  }

  heading('Powiadomienia webhook');
  if (env.WEBHOOK_ENABLED) {
    // sam adres jest sekretem, wiec pokazujemy tylko tyle, zeby dalo sie go rozpoznac
    const shortUrl = env.WEBHOOK_URL.replace(/(https?:\/\/[^/]+\/).*/, '$1...');
    console.log(`${OK}Wlaczone, adres: ${shortUrl}`);
    console.log(`${OK}Wysylka od poziomu: ${env.WEBHOOK_MIN_LEVEL}`);
    console.log(
      env.DISCORD_USER_ID
        ? `${OK}Ping uzytkownika Discorda ${env.DISCORD_USER_ID} od poziomu ${env.WEBHOOK_PING_LEVEL}`
        : `${WARN}DISCORD_USER_ID puste, wiadomosci przyjda bez oznaczenia uzytkownika`,
    );
    console.log(`${OK}Wyciszanie powtorek: ${env.WEBHOOK_COOLDOWN_MINUTES} min na rodzaj zdarzenia`);
    console.log(`        Test wysylki:  npm run webhook:test`);
  } else {
    console.log(`${OK}Wylaczone (WEBHOOK_ENABLED=false), o bledach dowiesz sie tylko z logu`);
  }

  heading('Panel i baza danych');
  if (env.PANEL) {
    console.log(`${OK}Panel wlaczony: http://${env.PANEL_HOST}:${env.PANEL_PORT}`);
    if (env.PANEL_HOST === '0.0.0.0') {
      console.log(
        `${WARN}PANEL_HOST=0.0.0.0 wystawia panel na caly swiat. ` +
          `Zabezpiecz go firewallem albo postaw za reverse proxy z HTTPS.`,
      );
    }
  } else {
    console.log(`${OK}Panel wylaczony (PANEL=false), worker dziala samodzielnie`);
  }

  if (env.DB_ENABLED) {
    const error = await testConnection(env);
    if (error) {
      console.log(`${FAIL}Brak polaczenia z baza ${env.DB_USER}@${env.DB_HOST}:${env.DB_PORT}/${env.DB_NAME}`);
      console.log(`        ${error}`);
      problems += 1;
    } else {
      console.log(`${OK}Baza danych odpowiada (${env.DB_HOST}:${env.DB_PORT}/${env.DB_NAME})`);
    }

    // Pula zostaje otwarta po tescie, a polaczenie z wlaczonym keepAlive trzyma
    // petle zdarzen przy zyciu. Bez tego zamkniecia `npm run check` wypisywal
    // caly raport i NIE WRACAL do terminala - widac to bylo dopiero wtedy, gdy
    // baza faktycznie odpowiada, bo sciezka bledu konczyla proces sama.
    await closePool();
  } else {
    console.log(`${OK}Baza wylaczona, historia odtwarzania nie bedzie zapisywana`);
  }

  heading('Pliki i katalogi');
  for (const [label, path] of [
    ['Katalog danych', env.DATA_DIR],
    ['Profil przegladarki', env.PROFILE_DIR],
  ] as const) {
    const absolute = resolvePath(path);
    const exists = existsSync(absolute);
    console.log(`${exists ? OK : WARN}${label}: ${absolute}${exists ? '' : ' (zostanie utworzony)'}`);
  }

  // Nosnikiem sesji jest auth-state.json, a nie sam profil Chrome: ciasteczka
  // logowania Spotify sa sesyjne, wiec profil na dysku ich nie zachowuje.
  const authStateExists = existsSync(resolvePath(env.DATA_DIR, 'auth-state.json'));
  console.log(
    authStateExists
      ? `${OK}Zapisana sesja istnieje (data/auth-state.json), logowanie zapewne nie bedzie potrzebne`
      : `${WARN}Brak zapisanej sesji, przy pierwszym starcie program poprosi o kod z e-maila`,
  );

  console.log();
  if (problems === 0) {
    console.log('Konfiguracja wyglada poprawnie. Nastepny krok: npm run login\n');
  } else {
    console.log(`Znaleziono ${problems} problem(y) do naprawienia przed startem.\n`);
    process.exit(1);
  }
}

main().catch((err: unknown) => {
  if (err instanceof ConfigError) {
    console.error(`\n[x] ${err.message}\n`);
    process.exit(2);
  }
  console.error('\n[x] Nieoczekiwany blad:', err);
  process.exit(1);
});
