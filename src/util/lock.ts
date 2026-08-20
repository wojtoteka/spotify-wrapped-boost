/**
 * Blokada pojedynczej instancji.
 *
 * Zabezpieczenie: dwie kopie programu grajace jednoczesnie na jednym koncie
 * to najszybszy sposob na wzbudzenie podejrzen po stronie Spotify
 * (rownolegle strumienie z tego samego konta) i na rozjechanie limitu dobowego.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export class LockError extends Error {}

/** Sprawdza czy proces o danym PID nadal zyje (bez wysylania sygnalu). */
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM oznacza, ze proces istnieje, ale nalezy do innego uzytkownika
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export interface InstanceLock {
  release(): void;
}

/**
 * Zaklada blokade. Jesli plik istnieje, ale wskazany PID juz nie zyje,
 * blokada jest uznana za osierocona i przejmowana.
 */
export function acquireLock(lockFile: string): InstanceLock {
  mkdirSync(dirname(lockFile), { recursive: true });

  if (existsSync(lockFile)) {
    const raw = readFileSync(lockFile, 'utf8').trim();
    const pid = Number.parseInt(raw, 10);

    if (Number.isInteger(pid) && pid > 0 && isProcessAlive(pid)) {
      throw new LockError(
        `Inna instancja programu juz dziala (PID ${pid}). ` +
          `Zatrzymaj ja albo usun plik blokady: ${lockFile}`,
      );
    }
    // osierocony plik po ubitym procesie — mozna nadpisac
    rmSync(lockFile, { force: true });
  }

  writeFileSync(lockFile, String(process.pid), 'utf8');
  let released = false;

  return {
    release(): void {
      if (released) return;
      released = true;
      try {
        rmSync(lockFile, { force: true });
      } catch {
        // brak pliku przy zwalnianiu nie jest bledem
      }
    },
  };
}
