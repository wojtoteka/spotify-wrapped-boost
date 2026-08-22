/**
 * Punkt wejscia workera.
 *
 * Odpowiada za: wczytanie konfiguracji, blokade pojedynczej instancji,
 * podpiecie sygnalow, sledzenie zmian w music.json i uruchomienie orkiestratora.
 *
 * Filozofia obslugi awarii jest dwupoziomowa:
 *   * bledy przewidywalne (Spotify, siec, przegladarka) lapie orkiestrator
 *     i sam sie po nich podnosi, bez konczenia procesu,
 *   * bledy nieprzewidziane koncza proces kodem 1, wtedy do gry wchodzi
 *     PM2 albo systemd i podnosi go od nowa. Proces, ktory nie wie,
 *     w jakim jest stanie, jest gorszy niz proces zrestartowany.
 */
import { resolve as resolvePath } from 'node:path';
import { watchFile, unwatchFile } from 'node:fs';
import { ConfigError, loadEnv } from './config/env.js';
import { loadPlaylists } from './config/playlists.js';
import { createRecorder } from './db/repository.js';
import { HealthMonitor } from './core/health.js';
import { Orchestrator } from './core/orchestrator.js';
import { PlaylistPicker } from './core/picker.js';
import { createSpotifyApi } from './core/spotify-api.js';
import { StateStore } from './core/state.js';
import { configureLogger, createLogger } from './util/logger.js';
import { LockError, acquireLock } from './util/lock.js';
import { type Notifier, createNotifier } from './util/notifier.js';
import { watchOwner } from './util/owner.js';

/**
 * Notyfikator dostepny takze dla obslugi bledow krytycznych na dole pliku.
 * Powstaje dopiero po wczytaniu .env, wiec do tego czasu jest pusty.
 */
let fatalNotifier: Notifier | null = null;

/**
 * Ostatnia proba wyslania webhooka przed zakonczeniem procesu.
 * Czekanie jest krotkie i ograniczone: lepiej stracic wiadomosc niz zawiesic
 * zamykanie procesu, ktory i tak jest juz w zlym stanie.
 */
async function notifyFatal(title: string, message: string): Promise<void> {
  if (!fatalNotifier) return;
  fatalNotifier.notify({ level: 'error', kind: 'fatal', title, message });
  await fatalNotifier.flush(3_000);
}

/** Zwiezly opis bledu do wiadomosci na webhooku. */
function describeError(err: unknown): string {
  const text = err instanceof Error ? (err.stack ?? err.message) : String(err);
  return text.slice(0, 1500);
}

async function main(): Promise<void> {
  const env = loadEnv();

  configureLogger({ level: env.LOG_LEVEL, file: env.LOG_FILE });
  const log = createLogger('app');

  log.info('='.repeat(72));
  log.info('spotify-wrapped-boost, projekt edukacyjny');
  log.info(`Strefa czasowa: ${env.TZ} | PID: ${process.pid}`);
  log.info('='.repeat(72));

  // --- blokada pojedynczej instancji ---------------------------------------
  const lock = acquireLock(resolvePath(env.DATA_DIR, 'worker.lock'));

  // --- konfiguracja odtwarzania --------------------------------------------
  const playlists = loadPlaylists(env.MUSIC_FILE);
  const picker = new PlaylistPicker(playlists, env.NO_REPEAT_WINDOW);
  const state = StateStore.load(env.DATA_DIR, log.child('state'));

  const notifier = createNotifier(env, log);
  fatalNotifier = notifier;
  log.info(
    notifier.enabled
      ? `Powiadomienia webhook: wlaczone od poziomu ${env.WEBHOOK_MIN_LEVEL}` +
        (env.DISCORD_USER_ID
          ? `, ping uzytkownika ${env.DISCORD_USER_ID} od poziomu ${env.WEBHOOK_PING_LEVEL}`
          : ', bez pingu')
      : 'Powiadomienia webhook: wylaczone (WEBHOOK_ENABLED=false)',
  );

  const recorder = createRecorder(env, log, notifier);

  // Kontrola przez Web API Spotify. Nie steruje odtwarzaniem, tylko sprawdza,
  // czy Spotify widzi i zalicza to, co robi przegladarka.
  const health = new HealthMonitor(
    createSpotifyApi(env, log.child('spotify')),
    env,
    log.child('kontrola'),
  );

  // --- sygnaly zamkniecia ---------------------------------------------------
  const controller = new AbortController();
  let shuttingDown = false;

  const requestShutdown = (cause: string): void => {
    if (shuttingDown) {
      log.warn(`${cause}, a zamykanie juz trwa - koncze natychmiast`);
      process.exit(130);
    }
    shuttingDown = true;
    log.info(`${cause}, zamykam sie porzadnie`);
    controller.abort();
  };

  process.on('SIGINT', () => requestShutdown('Odebrano SIGINT'));
  process.on('SIGTERM', () => requestShutdown('Odebrano SIGTERM'));

  // --- panel jako wlasciciel procesu ---------------------------------------
  // Worker uruchomiony z panelu konczy prace razem z nim: zamkniecie panelu ma
  // znaczyc to, na co wyglada. Zamykanie idzie ta sama droga co po Ctrl+C,
  // wiec biezaca sesja zostaje domknieta, a statystyki zapisane.
  const owner = watchOwner(env.DATA_DIR, requestShutdown);

  const orchestrator = new Orchestrator(
    env,
    playlists,
    picker,
    state,
    recorder,
    notifier,
    health,
    log.child('run'),
    controller.signal,
  );

  // --- sledzenie zmian w music.json ----------------------------------------
  // Panel zapisuje ten plik bezposrednio, wiec worker musi zauwazyc zmiane.
  // watchFile (odpytywanie) zamiast watch, bo zdarzenia systemu plikow
  // bywaja niewiarygodne na woluminach sieciowych i w kontenerach.
  const musicPath = resolvePath(env.MUSIC_FILE);
  watchFile(musicPath, { interval: 10_000 }, (curr, prev) => {
    if (curr.mtimeMs === prev.mtimeMs) return;
    try {
      orchestrator.reloadPlaylists(loadPlaylists(env.MUSIC_FILE));
    } catch (err) {
      log.error('Zmieniony music.json jest niepoprawny, zostaje przy poprzedniej wersji', err);
    }
  });

  try {
    await orchestrator.run();
  } finally {
    owner.stop();
    unwatchFile(musicPath);
    await notifier.flush();
    await recorder.close();
    lock.release();
    log.info('Do zobaczenia.');
  }
}

// Bledy, ktorych nikt nie zlapal, sa powodem do restartu, nie do udawania,
// ze wszystko jest w porzadku.
process.on('uncaughtException', (err) => {
  createLogger('fatal').error('Nieobsluzony wyjatek, koncze proces', err);
  void notifyFatal('Nieobsluzony wyjatek, proces konczy prace', describeError(err)).finally(() =>
    process.exit(1),
  );
});

process.on('unhandledRejection', (reason) => {
  createLogger('fatal').error('Nieobsluzone odrzucenie obietnicy, koncze proces', reason);
  void notifyFatal(
    'Nieobsluzone odrzucenie obietnicy, proces konczy prace',
    describeError(reason),
  ).finally(() => process.exit(1));
});

main().catch(async (err: unknown) => {
  const log = createLogger('fatal');

  // Blad konfiguracji i zajeta blokada sa "zdrowe": program celowo nie wstaje,
  // a webhook zwykle nie jest jeszcze skonfigurowany, wiec nie ma go czym wyslac.
  if (err instanceof ConfigError) {
    log.error(`Blad konfiguracji:\n${err.message}`);
    process.exit(2);
  }
  if (err instanceof LockError) {
    log.error(err.message);
    process.exit(3);
  }

  log.error('Nieoczekiwany blad przy starcie', err);
  await notifyFatal('Program nie zdolal wystartowac', describeError(err));
  process.exit(1);
});
