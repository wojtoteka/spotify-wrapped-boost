/**
 * Testy blokady pojedynczej instancji.
 *
 * Blokada odpowiada na jedno pytanie: czy na tym koncie gra juz ktos inny.
 * Dwa bledy sa tu rownie kosztowne - falszywe "tak" (worker nie wstanie po
 * twardym ubiciu poprzedniego) i falszywe "nie" (dwie kopie graja naraz).
 * Dlatego kazdy wariant pliku blokady ma tu swoj przypadek.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { LOCK_STALE_MS, LockError, acquireLock } from '../../src/util/lock.js';
import { tempDir } from '../helpers/stubs.js';

/**
 * Numer procesu, ktorego na pewno nie ma.
 * Tuz pod granica pid_max Linuksa, na Windowsie rownie nieuzywany.
 */
const MARTWY_PID = 4_194_303;

function lockPath(t: TestContext): string {
  return join(tempDir(t), 'worker.lock');
}

/** Podklada gotowy plik blokady i opcjonalnie postarza jego date. */
function podlozBlokade(
  path: string,
  pid: number,
  options: { heartbeat: boolean; ageMs?: number },
): void {
  const body = options.heartbeat
    ? `${pid}\n${JSON.stringify({ startedAt: Date.now(), pid })}\n`
    : `${pid}\n`;
  writeFileSync(path, body, 'utf8');

  if (options.ageMs) {
    const when = new Date(Date.now() - options.ageMs);
    utimesSync(path, when, when);
  }
}

describe('acquireLock', () => {
  it('zaklada blokade i zapisuje w niej wlasny PID', (t) => {
    const path = lockPath(t);
    const lock = acquireLock(path);
    t.after(() => lock.release());

    assert.equal(existsSync(path), true);
    const [pierwszaLinia] = readFileSync(path, 'utf8').split('\n');
    assert.equal(Number(pierwszaLinia), process.pid);
  });

  it('tworzy brakujacy katalog po drodze', (t) => {
    const path = join(tempDir(t), 'data', 'zagniezdzone', 'worker.lock');
    const lock = acquireLock(path);
    t.after(() => lock.release());
    assert.equal(existsSync(path), true);
  });

  it('zwolnienie kasuje plik i da sie je wywolac dwa razy', (t) => {
    const path = lockPath(t);
    const lock = acquireLock(path);

    lock.release();
    assert.equal(existsSync(path), false);
    lock.release(); // powtorka nie moze rzucac
  });

  it('nie wpuszcza drugiej instancji', (t) => {
    const path = lockPath(t);
    const lock = acquireLock(path);
    t.after(() => lock.release());

    assert.throws(() => acquireLock(path), (err: unknown) => {
      assert.ok(err instanceof LockError);
      assert.match(err.message, new RegExp(`PID ${process.pid}`));
      return true;
    });
  });

  it('przejmuje blokade po procesie, ktorego juz nie ma', (t) => {
    const path = lockPath(t);
    podlozBlokade(path, MARTWY_PID, { heartbeat: true });

    const lock = acquireLock(path);
    t.after(() => lock.release());

    assert.equal(Number(readFileSync(path, 'utf8').split('\n')[0]), process.pid);
  });

  it('przejmuje blokade z nieczytelnym numerem procesu', (t) => {
    const path = lockPath(t);
    writeFileSync(path, 'kompletne smieci\n', 'utf8');

    const lock = acquireLock(path);
    t.after(() => lock.release());

    assert.equal(Number(readFileSync(path, 'utf8').split('\n')[0]), process.pid);
  });

  it('przejmuje blokade, ktorej nikt od dawna nie odswiezyl', (t) => {
    const path = lockPath(t);
    // PID zywy (nasz wlasny), ale plik milczy dluzej niz wolno
    podlozBlokade(path, process.pid, { heartbeat: true, ageMs: LOCK_STALE_MS + 60_000 });

    const lock = acquireLock(path);
    t.after(() => lock.release());
    assert.equal(existsSync(path), true);
  });

  it('swieza blokada zywego procesu zostaje uszanowana', (t) => {
    const path = lockPath(t);
    podlozBlokade(path, process.pid, { heartbeat: true, ageMs: 1_000 });

    assert.throws(() => acquireLock(path), LockError);
  });

  it('stara blokada bez heartbeatu jest oceniana wylacznie po PID', (t) => {
    const path = lockPath(t);
    // wersja sprzed mechanizmu odswiezania nie pisala metadanych, wiec data
    // pliku nie jest tam zadnym dowodem - liczy sie tylko zywy proces
    podlozBlokade(path, process.pid, { heartbeat: false, ageMs: LOCK_STALE_MS * 10 });

    assert.throws(() => acquireLock(path), LockError);
  });
});
