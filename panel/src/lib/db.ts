/**
 * Dostep do bazy z poziomu panelu.
 *
 * Panel czyta te same tabele, ktore zapisuje worker. Jedyne, co panel do nich
 * pisze, to tabela `control` (polecenia pauzy/wznowienia) i `panel_users`.
 * Historia odtwarzania jest dla panelu tylko do odczytu.
 */
import 'server-only';
import { createPool, type Pool, type RowDataPacket } from 'mysql2/promise';
import { panelEnv } from './env';

declare global {
  // eslint-disable-next-line no-var
  var __panelPool: Pool | undefined;
}

/**
 * Pula trzymana na globalu, bo Next w trybie deweloperskim przeladowuje moduly
 * przy kazdej zmianie — bez tego po kilku zapisach skonczylyby sie polaczenia.
 */
export function db(): Pool {
  if (!globalThis.__panelPool) {
    globalThis.__panelPool = createPool({
      ...panelEnv.db,
      waitForConnections: true,
      connectionLimit: 5,
      idleTimeout: 60_000,
      enableKeepAlive: true,
      charset: 'utf8mb4_unicode_ci',
      timezone: 'local',
      multipleStatements: false,
    });
  }
  return globalThis.__panelPool;
}

/** Typ wartosci, ktore wolno przekazac jako parametr zapytania. */
export type SqlParam = string | number | boolean | Date | null;

/** Zapytanie zwracajace wiersze, z parametrami wiazanymi. */
export async function query<T extends RowDataPacket>(
  sql: string,
  params: SqlParam[] = [],
): Promise<T[]> {
  const [rows] = await db().execute<T[]>(sql, params);
  return rows;
}

/** Pierwszy wiersz albo null. */
export async function queryOne<T extends RowDataPacket>(
  sql: string,
  params: SqlParam[] = [],
): Promise<T | null> {
  const rows = await query<T>(sql, params);
  return rows[0] ?? null;
}

/** Polecenie zmieniajace dane. */
export async function execute(sql: string, params: SqlParam[] = []): Promise<void> {
  await db().execute(sql, params);
}

/** Czy baza w ogole odpowiada — uzywane do komunikatu na stronie. */
export async function databaseReachable(): Promise<string | null> {
  try {
    await query('SELECT 1 AS ok');
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}
