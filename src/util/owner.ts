/**
 * Nadzor nad procesem, ktory uruchomil workera.
 *
 * Worker odpalony z panelu jest jego przedluzeniem, a nie osobnym zyciem:
 * zamkniecie panelu ma konczyc takze granie. Bez tego ktos zamyka panel
 * w przekonaniu, ze wylaczyl program, a ten gra dalej - bez okna, bez sladu
 * na ekranie i bez oczywistego sposobu na zatrzymanie.
 *
 * Dlaczego nadzor siedzi w workerze, a nie w panelu:
 * tylko tak dziala zawsze. Panel zamkniety Ctrl+C, ubity twardo, zniszczony
 * razem z oknem terminala albo przewrocony bledem - w kazdym z tych przypadkow
 * po prostu znika. Pozegnania, ktorego sam nie dozyje, nie ma jak wyslac.
 * Na Windowsie doklada sie do tego brak sygnalow: zabicie workera przez panel
 * i tak nie byloby porzadnym zamknieciem, tylko urwaniem procesu w polowie
 * sesji. Worker pilnujacy wlasciciela zamyka sie sam i po swojemu - domyka
 * sesje, zapisuje statystyki, zwalnia blokade.
 *
 * Wlascicielem jest proces panelu (ten z `panel/scripts/run-next.mjs`), a jego
 * numer przychodzi w zmiennej SWB_OWNER_PID. Worker uruchomiony recznie przez
 * `npm start` albo przez PM2 nie ma wlasciciela i nadzoru nie wlacza - tam od
 * zatrzymania jest Ctrl+C i `pm2 stop`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** Zmienna, w ktorej panel podaje workerowi swoj numer procesu. */
export const OWNER_PID_ENV = 'SWB_OWNER_PID';

/**
 * Plik, w ktorym panel zapisuje, ktorego workera prowadzi.
 * Ta sama nazwa jest w `panel/src/lib/worker.ts`, po obu stronach musi
 * pozostac zgodna.
 */
export const OWNER_FILE = 'worker-owner.json';

/**
 * Plik, w ktorym worker potwierdza, ze przyjal nadzor.
 *
 * Panel obiecuje, ze uruchomiony przez niego worker skonczy prace razem z nim.
 * Sam nie ma jak tej obietnicy dotrzymac - caly mechanizm siedzi po stronie
 * workera - wiec musi ja od niego uslyszec, zamiast zakladac. Bez potwierdzenia
 * zostaje proces, ktory przezyje panel po cichu, a wlasnie o to chodzilo,
 * zeby sie nie zdarzalo. Najczestszy powod milczenia: dist/ zbudowane przed
 * powstaniem nadzoru, bo panel uruchamia dist/index.js, a nie zrodla.
 *
 * Ta sama nazwa jest w panel/src/lib/worker.ts, po obu stronach musi
 * pozostac zgodna.
 */
export const OWNER_ACK_FILE = 'worker-owner.ack';

/** Jak czesto sprawdzac, czy wlasciciel jeszcze zyje. */
const CHECK_INTERVAL_MS = 3_000;

/** Czy proces o danym PID nadal zyje. Ta sama logika co w util/lock.ts. */
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM oznacza, ze proces istnieje, ale nalezy do innego uzytkownika
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Numer workera, ktorego panel uwaza za swojego; null, gdy nie wiadomo. */
function ownedWorkerPid(markerFile: string): number | null {
  try {
    const marker: unknown = JSON.parse(readFileSync(markerFile, 'utf8'));
    const pid = (marker as { workerPid?: unknown }).workerPid;
    return typeof pid === 'number' && Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    // brak pliku albo nieczytelna tresc nie sa dowodem na nic - milczenie
    // nie moze zatrzymywac grajacego workera
    return null;
  }
}

export interface OwnerWatch {
  /** Numer pilnowanego panelu albo null, gdy worker nie ma wlasciciela. */
  ownerPid: number | null;
  /** Konczy nadzor, np. gdy worker i tak juz sie zamyka. */
  stop(): void;
}

/** Melduje panelowi, ze nadzor jest zalozony i dziala. */
function acknowledge(dataDir: string, ownerPid: number): void {
  try {
    writeFileSync(
      resolve(dataDir, OWNER_ACK_FILE),
      JSON.stringify({ workerPid: process.pid, ownerPid, at: Date.now() }),
      'utf8',
    );
  } catch {
    // Nieudany zapis wyglada dla panelu tak samo jak brak nadzoru, wiec panel
    // nie zostawi tego workera bez slowa. Nadzor i tak dziala - lepiej znosic
    // falszywy alarm niz proces, o ktorym nikt nie wie.
  }
}

/**
 * Pilnuje wlasciciela i wola `onGone`, gdy ten zniknie. Dokladnie raz.
 *
 * Sprawdzane sa dwie rzeczy:
 *   * czy proces wlasciciela nadal zyje,
 *   * czy panel wciaz uwaza ten proces za swojego workera.
 *
 * Drugi warunek jest zabezpieczeniem na oddany numer procesu: system potrafi
 * przydzielic numer po zamknietym panelu czemus zupelnie innemu, a wtedy sam
 * PID wyglada na zywy. Plik pisany przez panel przy kazdym uruchomieniu
 * workera rozstrzyga to jednoznacznie.
 *
 * Bez SWB_OWNER_PID funkcja nie robi nic i zwraca pusty nadzor.
 */
export function watchOwner(dataDir: string, onGone: (reason: string) => void): OwnerWatch {
  const ownerPid = Number.parseInt(process.env[OWNER_PID_ENV] ?? '', 10);
  if (!Number.isInteger(ownerPid) || ownerPid <= 0) return { ownerPid: null, stop: () => {} };

  const markerFile = resolve(dataDir, OWNER_FILE);
  let finished = false;

  /** Powod do zamkniecia albo null, gdy wszystko jest na miejscu. */
  function ownerLost(): string | null {
    if (!isProcessAlive(ownerPid)) return `Panel (PID ${ownerPid}) zostal zamkniety`;

    const owned = ownedWorkerPid(markerFile);
    if (owned !== null && owned !== process.pid) {
      return `Panel prowadzi teraz innego workera (PID ${owned})`;
    }

    return null;
  }

  const timer = setInterval(() => {
    if (finished) return;

    const reason = ownerLost();
    if (reason === null) return;

    finished = true;
    clearInterval(timer);
    onGone(reason);
  }, CHECK_INTERVAL_MS);

  // odpiety timer nie przedluza zycia procesu ani o chwile
  timer.unref?.();

  // dopiero teraz, gdy nadzor faktycznie chodzi, jest co potwierdzac
  acknowledge(dataDir, ownerPid);

  return {
    ownerPid,
    stop(): void {
      finished = true;
      clearInterval(timer);
    },
  };
}
