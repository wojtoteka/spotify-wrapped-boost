/**
 * Pula polaczen do MySQL/MariaDB.
 *
 * Worker moze dzialac calkiem bez bazy (DB_ENABLED=false i PANEL=false) -
 * wtedy ten modul nie jest w ogole dotykany. Gdy panel jest wlaczony,
 * baza staje sie obowiazkowa, bo to przez nia panel rozmawia z workerem.
 */
import { createPool, type Pool } from 'mysql2/promise';
import type { Env } from '../config/env.js';

let pool: Pool | null = null;

export function getPool(env: Env): Pool {
  if (pool) return pool;

  pool = createPool({
    host: env.DB_HOST,
    port: env.DB_PORT,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 5,
    // Krotki limit na samo nawiazanie polaczenia. Domyslne 10 s znaczy, ze
    // przy niedostepnej bazie (np. po restarcie WSL adres z DB_HOST przestaje
    // istniec) KAZDE zapytanie zamraza worker na 10 s. Petla sesji odpytuje
    // sterowanie co kilkanascie sekund, wiec obieg rozciagal sie z minuty
    // do kilku - i program wygladal na zawieszony, mimo ze tylko czekal.
    connectTimeout: 4_000,
    // dlugo dzialajacy proces nie moze trzymac w nieskonczonosc martwych polaczen
    idleTimeout: 60_000,
    enableKeepAlive: true,
    keepAliveInitialDelay: 30_000,
    charset: 'utf8mb4_unicode_ci',
    timezone: 'local',
    dateStrings: false,
    // zapytania sa budowane wylacznie z parametrow, wiec wielokrotne wyrazenia
    // nie sa potrzebne, wylaczenie ich zmniejsza pole do naduzyc
    multipleStatements: false,
  });

  return pool;
}

/** Zamyka pule, wolane przy zamykaniu procesu. */
export async function closePool(): Promise<void> {
  if (!pool) return;
  const current = pool;
  pool = null;
  await current.end().catch(() => undefined);
}

/** Szybki test polaczenia; zwraca komunikat bledu albo null przy sukcesie. */
export async function testConnection(env: Env): Promise<string | null> {
  try {
    const connection = await getPool(env).getConnection();
    try {
      await connection.query('SELECT 1');
      return null;
    } finally {
      connection.release();
    }
  } catch (err) {
    return (err as Error).message;
  }
}
