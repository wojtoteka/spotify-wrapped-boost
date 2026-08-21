/**
 * npm run webhook:test, wysylka probnej wiadomosci na skonfigurowany webhook.
 *
 * Po co osobne polecenie: bledny adres webhooka albo zle wklejone
 * DISCORD_USER_ID wychodza normalnie dopiero przy pierwszej prawdziwej awarii,
 * czyli w najgorszym mozliwym momencie. Tutaj widac to od razu.
 */
import { ConfigError, loadEnv } from '../config/env.js';
import { configureLogger, createLogger } from '../util/logger.js';
import { createNotifier } from '../util/notifier.js';

async function main(): Promise<void> {
  const env = loadEnv();
  configureLogger({ level: 'debug', file: null });
  const log = createLogger('webhook:test');

  if (!env.WEBHOOK_ENABLED) {
    log.error('WEBHOOK_ENABLED=false, nie ma czego testowac. Ustaw WEBHOOK_ENABLED=true w .env.');
    process.exit(2);
  }

  const notifier = createNotifier(env, log);

  log.info(`Wysylam wiadomosc probna na ${env.WEBHOOK_URL.replace(/(https?:\/\/[^/]+\/).*/, '$1...')}`);
  log.info(
    env.DISCORD_USER_ID
      ? `Wiadomosc oznaczy uzytkownika ${env.DISCORD_USER_ID}`
      : 'DISCORD_USER_ID jest puste, wiadomosc przyjdzie bez oznaczenia uzytkownika',
  );

  notifier.notify({
    level: 'error', // najwyzszy poziom, zeby przeszla przez kazde ustawienie WEBHOOK_MIN_LEVEL
    kind: 'webhook_test',
    title: 'Wiadomosc probna',
    message:
      'Jesli to czytasz, powiadomienia dzialaja. Tak samo beda wygladac zgloszenia ' +
      'o bledach, wygasnietej sesji Spotify i prosbach o kod jednorazowy.',
    fields: {
      Konto: env.SPOTIFY_EMAIL,
      Harmonogram: env.ACTIVE_HOURS_ENABLED
        ? `godziny pracy ${env.ACTIVE_HOURS_START}-${env.ACTIVE_HOURS_END}`
        : `cisza nocna ${env.QUIET_HOURS_START}-${env.QUIET_HOURS_END}`,
      'Poziom wysylki': env.WEBHOOK_MIN_LEVEL,
    },
  });

  await notifier.flush(15_000);
  log.info('Gotowe. Sprawdz kanal na Discordzie.');
  log.info('Jesli nic nie przyszlo, spojrz na ostrzezenia powyzej, sa tam kody odpowiedzi HTTP.');
}

main().catch((err: unknown) => {
  const log = createLogger('webhook:test');
  if (err instanceof ConfigError) {
    log.error(`Blad konfiguracji:\n${err.message}`);
    process.exit(2);
  }
  log.error('Test webhooka nie powiodl sie', err);
  process.exit(1);
});
