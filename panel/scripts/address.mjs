/** Wspolne czytanie glownego .env projektu: adres panelu i katalog danych. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** Glowny .env projektu, panel stoi pietro nizej. */
const projectEnvFile = resolve(process.cwd(), '..', '.env');

function readEnvFile(path) {
  try {
    const values = {};
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (match) values[match[1]] = match[2].trim();
    }
    return values;
  } catch {
    return {};
  }
}

export function resolvePanelAddress() {
  const env = { ...readEnvFile(projectEnvFile), ...process.env };

  const port = Number(env.PANEL_PORT || 3000);
  const host = env.PANEL_HOST || '127.0.0.1';

  if (env.PANEL && !['true', '1', 'yes', 'tak', 'on'].includes(String(env.PANEL).toLowerCase())) {
    console.warn('[panel] Uwaga: PANEL=false w .env, worker nie bedzie zapisywal danych do bazy.');
  }

  return { host, port: Number.isFinite(port) ? port : 3000 };
}

/** Katalog danych workera, ten sam, ktory widzi panel i sam worker. */
export function resolveDataDir() {
  const env = { ...readEnvFile(projectEnvFile), ...process.env };
  return resolve(process.cwd(), '..', (env.DATA_DIR || './data').replace(/^\.\//, ''));
}
