/**
 * Pozegnanie panelu w terminalu.
 *
 * Worker uruchomiony z panelu konczy prace razem z nim (src/util/owner.ts),
 * ale robi to po swojemu: domyka biezaca sesje, zapisuje statystyki i dopiero
 * wtedy znika. Miedzy Ctrl+C a cisza mija kilkanascie sekund, w ktorych
 * program wciaz gra - i wlasnie o tym jest ten komunikat. Milczace zamkniecie
 * panelu zostawialoby czlowieka z pytaniem, czy cos jeszcze chodzi w tle.
 *
 * Workera uruchomionego osobno (`npm start`, PM2) panel nie rusza i wtedy nie
 * ma tu nic do powiedzenia.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { resolveDataDir } from './address.mjs';

/** Ta sama nazwa co w src/util/owner.ts i panel/src/lib/worker.ts. */
const OWNER_FILE = 'worker-owner.json';
const LOCK_FILE = 'worker.lock';

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/** Numer zapisany w pliku albo null, gdy pliku nie ma lub jest nieczytelny. */
function pidFrom(path, read) {
  try {
    return read(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/** PID workera prowadzonego przez panel, o ile taki wciaz dziala. */
function ownedWorkerPid() {
  const dataDir = resolveDataDir();

  const owned = pidFrom(resolve(dataDir, OWNER_FILE), (raw) => JSON.parse(raw).workerPid ?? null);
  if (!Number.isInteger(owned) || owned <= 0) return null;

  // blokada mowi, ktory worker chodzi teraz; znacznik po poprzednim,
  // juz zamknietym procesie nie jest zadnym powodem do komunikatu
  const locked = pidFrom(resolve(dataDir, LOCK_FILE), (raw) => Number.parseInt(raw.trim(), 10));
  if (locked !== owned || !isProcessAlive(owned)) return null;

  return owned;
}

/** Wypisuje, co dzieje sie z workerem po zamknieciu panelu. */
export function announceWorkerShutdown() {
  const pid = ownedWorkerPid();
  if (pid === null) return;

  const line = '-'.repeat(66);
  console.log(
    [
      '',
      line,
      ` Panel zamkniety. Worker (PID ${pid}) tez konczy prace,`,
      ' bo zostal uruchomiony z panelu.',
      '',
      ' Domyka biezaca sesje i zapisuje statystyki, wiec przez',
      ' kilkanascie sekund jeszcze go widac w systemie.',
      '',
      ' Zeby granie trwalo niezaleznie od panelu, uruchamiaj workera',
      ' osobno:  npm start   (w katalogu glownym projektu)',
      line,
      '',
    ].join('\n'),
  );
}
