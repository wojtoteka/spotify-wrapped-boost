/**
 * npm run login, jednorazowe zalogowanie i zapisanie sesji w profilu.
 *
 * Warto uruchomic to raz, zanim worker pojdzie pod PM2: tutaj terminal jest
 * interaktywny, wiec kod z e-maila wpisuje sie normalnie z klawiatury.
 * Pozniej worker korzysta juz z ciasteczek zapisanych w profilu przegladarki.
 */
import { ConfigError, loadEnv } from '../config/env.js';
import { launchBrowser } from '../core/browser.js';
import { ensureLoggedIn, isLoggedIn } from '../core/auth.js';
import { configureLogger, createLogger } from '../util/logger.js';
import { sleep } from '../util/time.js';

async function main(): Promise<void> {
  const env = loadEnv();
  configureLogger({ level: 'debug', file: env.LOG_FILE });
  const log = createLogger('login');

  const controller = new AbortController();
  process.on('SIGINT', () => controller.abort());

  // logowanie robi sie recznie, wiec okno musi byc widoczne nawet przy
  // HIDE_BROWSER_WINDOW=true - inaczej nie ma jak kliknac w captche
  const browser = await launchBrowser(env, log.child('browser'), { hideWindow: false });

  try {
    await ensureLoggedIn(browser.page, env, log, controller.signal);

    // krotka chwila na dokonczenie zapisu ciasteczek do profilu na dysku
    await sleep(3_000);

    if (await isLoggedIn(browser.page, 10_000)) {
      log.info('Sesja zapisana w profilu przegladarki.');
      log.info('Mozesz teraz uruchomic worker: npm run dev  (albo npm start po zbudowaniu)');
    } else {
      log.error('Logowanie zakonczylo sie, ale sesja nie zostala potwierdzona.');
      process.exitCode = 1;
    }
  } finally {
    await browser.close();
  }
}

main().catch((err: unknown) => {
  const log = createLogger('login');
  if (err instanceof ConfigError) {
    log.error(`Blad konfiguracji:\n${err.message}`);
    process.exit(2);
  }
  log.error('Logowanie nie powiodlo sie', err);
  process.exit(1);
});
