/**
 * npm run panel:user -- <e-mail> <haslo>
 *
 * Zaklada albo aktualizuje konto do panelu. Haslo trafia do bazy wylacznie
 * jako skrot bcrypt — w tabeli nie ma miejsca na haslo jawne.
 */
import bcrypt from 'bcryptjs';
import { ConfigError, loadEnv } from '../config/env.js';
import { closePool, getPool } from '../db/pool.js';
import { configureLogger, createLogger } from '../util/logger.js';

const MIN_PASSWORD_LENGTH = 8;

async function main(): Promise<void> {
  const env = loadEnv();
  configureLogger({ level: env.LOG_LEVEL, file: null });
  const log = createLogger('panel:user');

  const [emailArg, passwordArg] = process.argv.slice(2);

  if (!emailArg || !passwordArg) {
    console.error('\nUzycie:  npm run panel:user -- <e-mail> <haslo>\n');
    process.exit(2);
  }

  const email = emailArg.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    log.error(`"${email}" nie wyglada na adres e-mail`);
    process.exit(2);
  }

  if (passwordArg.length < MIN_PASSWORD_LENGTH) {
    log.error(`Haslo musi miec co najmniej ${MIN_PASSWORD_LENGTH} znakow`);
    process.exit(2);
  }

  if (!env.DB_ENABLED) {
    log.error('DB_ENABLED=false — panel wymaga bazy danych.');
    process.exit(2);
  }

  const hash = await bcrypt.hash(passwordArg, 12);

  try {
    await getPool(env).execute(
      `INSERT INTO panel_users (email, password_hash)
       VALUES (?, ?)
       ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash)`,
      [email, hash],
    );
    log.info(`Konto ${email} gotowe. Zaloguj sie na http://${env.PANEL_HOST}:${env.PANEL_PORT}`);
  } finally {
    await closePool();
  }
}

main().catch((err: unknown) => {
  const log = createLogger('panel:user');
  if (err instanceof ConfigError) {
    log.error(`Blad konfiguracji:\n${err.message}`);
    process.exit(2);
  }
  log.error('Nie udalo sie zapisac konta', err);
  process.exit(1);
});
