/**
 * Sterowanie workerem z panelu.
 *
 * Panel nie rozmawia z workerem po sieci — zapisuje zadany tryb do tabeli
 * `control`, a worker odpytuje ja co CONTROL_POLL_SECONDS. Rozwiazanie jest
 * odporne na restart obu stron: polecenie przetrwa w bazie nawet wtedy, gdy
 * worker akurat sie podnosi.
 */
import 'server-only';
import type { RowDataPacket } from 'mysql2';
import { execute, queryOne } from './db';

export interface Control {
  mode: 'run' | 'pause';
  pausedUntil: string | null;
  reason: string;
  updatedBy: string;
  updatedAt: string;
  /** Czy pauza nadal obowiazuje (mogla wygasnac sama). */
  active: boolean;
}

interface ControlRow extends RowDataPacket {
  mode: string;
  paused_until: Date | null;
  reason: string;
  updated_by: string;
  updated_at: Date;
}

export async function getControl(): Promise<Control> {
  const row = await queryOne<ControlRow>(
    'SELECT mode, paused_until, reason, updated_by, updated_at FROM control WHERE id = 1',
  );

  if (!row) {
    return {
      mode: 'run',
      pausedUntil: null,
      reason: '',
      updatedBy: '',
      updatedAt: new Date().toISOString(),
      active: false,
    };
  }

  const pausedUntil = row.paused_until ? new Date(row.paused_until) : null;
  const expired = pausedUntil !== null && pausedUntil.getTime() <= Date.now();

  return {
    mode: row.mode === 'pause' ? 'pause' : 'run',
    pausedUntil: pausedUntil ? pausedUntil.toISOString() : null,
    reason: row.reason,
    updatedBy: row.updated_by,
    updatedAt: new Date(row.updated_at).toISOString(),
    active: row.mode === 'pause' && !expired,
  };
}

/** Maksymalna dlugosc pauzy z zegarem — tydzien. Dluzej: pauza bezterminowa. */
const MAX_PAUSE_MINUTES = 7 * 24 * 60;

/**
 * Wstrzymuje workera.
 * `minutes === null` oznacza pauze bezterminowa — do recznego wznowienia.
 */
export async function pauseWorker(
  minutes: number | null,
  reason: string,
  by: string,
): Promise<void> {
  if (minutes !== null) {
    if (!Number.isFinite(minutes) || minutes < 1) {
      throw new Error('Czas pauzy musi byc liczba minut nie mniejsza niz 1');
    }
    if (minutes > MAX_PAUSE_MINUTES) {
      throw new Error(
        `Najdluzsza pauza z zegarem to ${MAX_PAUSE_MINUTES} min (7 dni). ` +
          `Na dluzej uzyj pauzy bezterminowej.`,
      );
    }
  }

  await execute(
    `UPDATE control
        SET mode = 'pause',
            paused_until = ${minutes === null ? 'NULL' : 'DATE_ADD(NOW(), INTERVAL ? MINUTE)'},
            reason = ?, updated_by = ?, updated_at = NOW()
      WHERE id = 1`,
    minutes === null
      ? [reason.slice(0, 190), by.slice(0, 190)]
      : [Math.round(minutes), reason.slice(0, 190), by.slice(0, 190)],
  );
}

/** Wznawia prace workera. */
export async function resumeWorker(by: string): Promise<void> {
  await execute(
    `UPDATE control
        SET mode = 'run', paused_until = NULL, reason = '', updated_by = ?, updated_at = NOW()
      WHERE id = 1`,
    [by.slice(0, 190)],
  );
}
