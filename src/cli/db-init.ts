/**
 * npm run db:init — zaklada tabele w bazie.
 *
 * Skrypt jest idempotentny (same CREATE TABLE IF NOT EXISTS), wiec mozna go
 * uruchamiac wielokrotnie, takze po aktualizacji projektu.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigError, loadEnv } from '../config/env.js';
import { closePool, getPool } from '../db/pool.js';
import { configureLogger, createLogger } from '../util/logger.js';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Rozbija plik .sql na pojedyncze polecenia.
 * Pula ma wylaczone multipleStatements, wiec wysylamy je po kolei — przy okazji
 * blad w jednym poleceniu wskazuje dokladnie, ktore z nich zawiodlo.
 */
function splitStatements(sql: string): string[] {
  return sql
    .split(/;\s*$/m)
    .map((statement) =>
      statement
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n')
        .trim(),
    )
    .filter((statement) => statement.length > 0);
}

async function main(): Promise<void> {
  const env = loadEnv();
  configureLogger({ level: env.LOG_LEVEL, file: null });
  const log = createLogger('db:init');

  if (!env.DB_ENABLED) {
    log.error('DB_ENABLED=false — wlacz baze w .env, zanim zalozysz tabele.');
    process.exit(2);
  }

  // schemat lezy obok zrodel; po zbudowaniu do dist trzeba siegnac do src
  const candidates = [
    resolvePath(here, 'schema.sql'),
    resolvePath(here, '..', 'db', 'schema.sql'),
    resolvePath(here, '..', '..', 'src', 'db', 'schema.sql'),
  ];

  const schemaPath = candidates.find((path) => {
    try {
      readFileSync(path, 'utf8');
      return true;
    } catch {
      return false;
    }
  });

  if (!schemaPath) {
    log.error(`Nie znalazlem schema.sql. Szukalem w:\n  ${candidates.join('\n  ')}`);
    process.exit(1);
  }

  const statements = splitStatements(readFileSync(schemaPath, 'utf8'));
  log.info(`Wykonuje ${statements.length} polecen z ${schemaPath}`);

  const pool = getPool(env);

  try {
    for (const [index, statement] of statements.entries()) {
      const label = statement.slice(0, 60).replace(/\s+/g, ' ');
      try {
        await pool.query(statement);
        log.info(`  [${index + 1}/${statements.length}] ${label}...`);
      } catch (err) {
        log.error(`  [${index + 1}/${statements.length}] NIEPOWODZENIE: ${label}...`, err);
        throw err;
      }
    }
    log.info('Schemat gotowy.');
    log.info('Nastepny krok — konto do panelu:  npm run panel:user -- e-mail haslo');
  } finally {
    await closePool();
  }
}

main().catch((err: unknown) => {
  const log = createLogger('db:init');
  if (err instanceof ConfigError) {
    log.error(`Blad konfiguracji:\n${err.message}`);
    process.exit(2);
  }
  log.error('Zakladanie schematu nie powiodlo sie', err);
  process.exit(1);
});
