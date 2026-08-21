/**
 * Blokada pojedynczej instancji.
 *
 * Zabezpieczenie: dwie kopie programu grajace jednoczesnie na jednym koncie
 * to najszybszy sposob na wzbudzenie podejrzen po stronie Spotify
 * (rownolegle strumienie z tego samego konta) i na rozjechanie limitu dobowego.
 *
 * Sam PID na to nie wystarcza. Windows przydziela numery procesow ponownie,
 * a proces ubity twardo (albo konczony przez `process.exit` w obsludze
 * nieprzewidzianego bledu) nie zdazy skasowac pliku. Osierocona blokada
 * z numerem, ktory system zdazyl juz oddac czemus innemu, wyglada wtedy jak
 * dzialajaca instancja: worker odmawia startu, a panel pokazuje "Uruchomiony"
 * dla procesu, ktorego nie ma.
 *
 * Dlatego zyjacy worker ODSWIEZA plik blokady co pol minuty, a blokada
 * nietkniete przez `LOCK_STALE_MS` jest uznana za osierocona niezaleznie od
 * tego, co system mowi o numerze procesu. Format pliku:
 *
 *   linia 1: sam PID (czyta go takze panel, takze w starszej wersji),
 *   linia 2: metadane JSON, po nich poznajemy blokade umiejaca sie odswiezac.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export class LockError extends Error {}

/** Jak czesto zywy proces odswieza swoja blokade. */
const LOCK_REFRESH_MS = 30_000;

/** Po jakim czasie bez odswiezenia blokada jest uznana za osierocona. */
export const LOCK_STALE_MS = 150_000;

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

/** Czy plik blokady pochodzi z wersji, ktora umie sie odswiezac. */
function hasHeartbeat(raw: string): boolean {
  return raw.includes('"startedAt"');
}

/** Czy blokada milczy tak dlugo, ze jej wlasciciel na pewno juz nie zyje. */
function isStale(lockFile: string, raw: string): boolean {
  // starsza wersja workera nie odswiezala pliku, wiec brak swiezosci nie jest
  // tam zadnym dowodem - przy takiej blokadzie zostajemy przy samym PID-zie
  if (!hasHeartbeat(raw)) return false;

  try {
    return Date.now() - statSync(lockFile).mtimeMs > LOCK_STALE_MS;
  } catch {
    return false;
  }
}

export interface InstanceLock {
  release(): void;
}

/** Tresc pliku blokady: PID w pierwszej linii, metadane w drugiej. */
function lockContents(): string {
  return `${process.pid}\n${JSON.stringify({ startedAt: Date.now(), pid: process.pid })}\n`;
}

/**
 * Zaklada blokade. Plik po martwym procesie (albo taki, ktorego nikt od dawna
 * nie odswiezyl) jest uznany za osierocony i przejmowany.
 */
export function acquireLock(lockFile: string): InstanceLock {
  mkdirSync(dirname(lockFile), { recursive: true });

  if (existsSync(lockFile)) {
    const raw = readFileSync(lockFile, 'utf8');
    const pid = Number.parseInt(raw.trim(), 10);

    if (Number.isInteger(pid) && pid > 0 && isProcessAlive(pid) && !isStale(lockFile, raw)) {
      throw new LockError(
        `Inna instancja programu juz dziala (PID ${pid}). ` +
          `Zatrzymaj ja albo usun plik blokady: ${lockFile}`,
      );
    }
    // osierocony plik po ubitym procesie albo po numerze oddanym komus innemu
    rmSync(lockFile, { force: true });
  }

  writeFileSync(lockFile, lockContents(), 'utf8');
  let released = false;

  // Odswiezanie jest tym, co odroznia zywa blokade od osieroconej. Timer jest
  // odpiety, wiec nie przedluza zycia procesu ani o chwile.
  const refresh = setInterval(() => {
    if (released) return;
    try {
      writeFileSync(lockFile, lockContents(), 'utf8');
    } catch {
      // brak zapisu to najwyzej starsza data pliku, nie powod do przerwania pracy
    }
  }, LOCK_REFRESH_MS);
  refresh.unref?.();

  return {
    release(): void {
      if (released) return;
      released = true;
      clearInterval(refresh);
      try {
        rmSync(lockFile, { force: true });
      } catch {
        // brak pliku przy zwalnianiu nie jest bledem
      }
    },
  };
}
